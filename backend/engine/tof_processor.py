"""8x8 VL53L5CX ToF 3D Point Cloud Processor & Blender/MuJoCo Exporter."""
import csv
import math
import struct
import time
import zlib
from pathlib import Path
from typing import List, Tuple


def _write_grayscale_png(path: Path, grid_u8: List[List[int]]) -> None:
    """Zero-dependency stdlib 8-bit grayscale PNG writer for MuJoCo <hfield>."""
    height = len(grid_u8)
    width = len(grid_u8[0]) if height > 0 else 0

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = bytearray()
    for row in grid_u8:
        raw.append(0)  # PNG filter type 0 (None)
        raw.extend(max(0, min(255, int(v))) for v in row)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    png_bytes = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), level=6))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(png_bytes)


def _depth_to_rgb(d: float) -> Tuple[int, int, int]:
    """Map distance (0.15 m .. 2.0 m) to vivid near-red -> mid-amber -> far-emerald RGB."""
    u = max(0.0, min(1.0, (d - 0.15) / 1.85))
    r = int(round(255 * (1.0 - u)))
    g = int(round(220 * (1.0 - abs(u - 0.5) * 1.4)))
    b = int(round(255 * u))
    return max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b))


class ToFProcessor:
    def __init__(self, exports_dir: Path):
        self.exports_dir = exports_dir
        self.exports_dir.mkdir(parents=True, exist_ok=True)
        self.fov_deg: float = 45.0
        self.imu_compensate: bool = True
        self.accumulating: bool = False
        self.max_accum_points: int = 4096

        self.latest_grid: List[float] = [1.0] * 64
        self.latest_points: List[Tuple[float, float, float, float, int, int]] = []
        self.accum_points: List[Tuple[float, float, float, float, int, int]] = []
        self._last_accum_t: float = 0.0

    def project_grid(
        self,
        tof_grid: List[float],
        roll: float = 0.0,
        pitch: float = 0.0,
        head_yaw: float = 0.0,
    ) -> List[Tuple[float, float, float, float, int, int]]:
        """Project 64-zone 8x8 depth array into 3D robot frame (+X fwd, +Y left, +Z up)."""
        if len(tof_grid) < 64:
            return []
        fov_rad = math.radians(self.fov_deg)
        cr, sr = math.cos(roll), math.sin(roll)
        cp, sp = math.cos(pitch), math.sin(pitch)
        cy, sy = math.cos(head_yaw), math.sin(head_yaw)

        pts: List[Tuple[float, float, float, float, int, int]] = []
        for r in range(8):
            for c in range(8):
                d = float(tof_grid[r * 8 + c])
                if d <= 0.02 or d > 4.0:
                    continue
                ang_y = ((3.5 - c) / 3.5) * (fov_rad / 2.0)  # +Y left
                ang_p = ((3.5 - r) / 3.5) * (fov_rad / 2.0)  # +Z up
                x = d
                y = d * math.tan(ang_y)
                z = d * math.tan(ang_p)

                # Apply head yaw + optional IMU roll/pitch leveling
                if head_yaw != 0.0:
                    x, y = cy * x - sy * y, sy * x + cy * y
                if self.imu_compensate:
                    # Ry(pitch) then Rx(roll)
                    x1 = cp * x + sp * z
                    z1 = -sp * x + cp * z
                    y2 = cr * y - sr * z1
                    z2 = sr * y + cr * z1
                    x, y, z = x1, y2, z2

                # Offset forward to sensor mount on front nose (13 cm fwd, 14 cm above floor)
                pts.append((round(x + 0.13, 4), round(y, 4), round(z + 0.14, 4), round(d, 4), r, c))
        return pts

    def update(self, tof_grid: List[float], roll: float, pitch: float) -> None:
        self.latest_grid = list(tof_grid[:64])
        self.latest_points = self.project_grid(self.latest_grid, roll, pitch)
        if self.accumulating:
            now = time.perf_counter()
            if now - self._last_accum_t >= 0.12:  # ~8 Hz accumulation cadence
                self._last_accum_t = now
                self.accum_points.extend(self.latest_points)
                if len(self.accum_points) > self.max_accum_points:
                    self.accum_points = self.accum_points[-self.max_accum_points :]

    def clear_scan(self) -> dict:
        self.accum_points.clear()
        return self.get_status()

    def get_active_points(self) -> List[Tuple[float, float, float, float, int, int]]:
        return self.accum_points if len(self.accum_points) > 0 else self.latest_points

    def get_status(self) -> dict:
        valid = [d for d in self.latest_grid if d > 0.02]
        return {
            "accumulating": self.accumulating,
            "imu_compensate": self.imu_compensate,
            "fov_deg": self.fov_deg,
            "live_count": len(self.latest_points),
            "accum_count": len(self.accum_points),
            "min_m": round(min(valid), 3) if valid else 0.0,
            "max_m": round(max(valid), 3) if valid else 0.0,
            "exports": sorted([p.name for p in self.exports_dir.iterdir() if p.is_file()])[-15:],
        }

    def export(self, fmt: str, label: str = "tof_scan") -> dict:
        pts = self.get_active_points()
        ts = time.strftime("%Y%m%d_%H%M%S")
        safe = "".join(c if c.isalnum() or c in "_-" else "_" for c in label) or "tof_scan"
        xml_snippet = None

        if fmt == "ply":
            fname = f"{safe}_{ts}.ply"
            fpath = self.exports_dir / fname
            lines = [
                "ply",
                "format ascii 1.0",
                f"element vertex {len(pts)}",
                "property float x",
                "property float y",
                "property float z",
                "property uchar red",
                "property uchar green",
                "property uchar blue",
                "end_header",
            ]
            for x, y, z, d, _, _ in pts:
                r, g, b = _depth_to_rgb(d)
                lines.append(f"{x:.4f} {y:.4f} {z:.4f} {r} {g} {b}")
            fpath.write_text("\n".join(lines) + "\n", encoding="utf-8")

        elif fmt == "obj":
            fname = f"{safe}_{ts}.obj"
            fpath = self.exports_dir / fname
            lines = [f"# Quadragon Studio VL53L5CX Point Cloud ({len(pts)} vertices)"]
            for x, y, z, _, _, _ in pts:
                lines.append(f"v {x:.4f} {y:.4f} {z:.4f}")
            fpath.write_text("\n".join(lines) + "\n", encoding="utf-8")

        elif fmt == "csv":
            fname = f"{safe}_{ts}.csv"
            fpath = self.exports_dir / fname
            with open(fpath, "w", newline="", encoding="utf-8") as f:
                w = csv.writer(f)
                w.writerow(["x_m", "y_m", "z_m", "depth_m", "row", "col"])
                w.writerows(pts)

        elif fmt == "mujoco_hfield":
            fname = f"{safe}_{ts}_hfield.png"
            fpath = self.exports_dir / fname
            # Convert 8x8 depth grid into an upsampled 32x32 grayscale elevation map (near = high obstacle)
            grid_u8: List[List[int]] = []
            for r32 in range(32):
                r8 = r32 // 4
                row_vals = []
                for c32 in range(32):
                    c8 = c32 // 4
                    d = self.latest_grid[r8 * 8 + c8]
                    # Map 0.15 m (close obstacle) -> 255, 2.0 m (open floor) -> 0
                    norm = max(0.0, min(1.0, 1.0 - (d - 0.15) / 1.85))
                    row_vals.append(int(round(norm * 255)))
                grid_u8.append(row_vals)
            _write_grayscale_png(fpath, grid_u8)
            xml_snippet = (
                f'<asset>\n'
                f'  <hfield name="tof_terrain" file="{fname}" size="0.8 0.8 0.25 0.02"/>\n'
                f'</asset>\n'
                f'<worldbody>\n'
                f'  <geom name="tof_obstacle" type="hfield" hfield="tof_terrain" pos="0.9 0 0"/>\n'
                f'</worldbody>'
            )
        else:
            return {"ok": False, "error": f"Unsupported format: {fmt}"}

        return {
            "ok": True,
            "format": fmt,
            "filename": fname,
            "point_count": len(pts),
            "download_url": f"/api/tof/download/{fname}",
            "mujoco_xml": xml_snippet,
            "status": self.get_status(),
        }
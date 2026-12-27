"""Zero-Point Calibration, Delta Auto-Encoder Mapper & Dissertation LaTeX Exporter."""
import asyncio
import json
from pathlib import Path
from typing import Dict, List, Optional


class CalibrationManager:
    def __init__(self, cal_path: Path, calibration: dict, geometry: dict):
        self.cal_path = cal_path
        self.calibration = calibration
        self.geometry = geometry
        self.delta_running = False
        self.last_delta_report: List[dict] = []

    def save(self) -> dict:
        with open(self.cal_path, "w", encoding="utf-8") as f:
            json.dump(self.calibration, f, indent=2)
        return {"saved": True, "path": str(self.cal_path)}

    def update_joint(self, idx: int, patch: Dict) -> dict:
        j = self.calibration["joints"][idx]
        for key in ("pca_pin", "tca_addr", "tca_ch", "zero_offset", "direction", "sim_sign", "sim_zero_rad"):
            if key in patch:
                j[key] = patch[key]
        self.save()
        return j

    def capture_zero(self, raw_enc: List[int], joint_idx: Optional[int] = None) -> dict:
        """Shadow Mode soft calibration: record live AS5600 ticks as neutral zero_offset."""
        if joint_idx is not None:
            self.calibration["joints"][joint_idx]["zero_offset"] = int(raw_enc[joint_idx])
        else:
            for i in range(12):
                self.calibration["joints"][i]["zero_offset"] = int(raw_enc[i])
        self.save()
        return {"captured": "all" if joint_idx is None else joint_idx, "joints": self.calibration["joints"]}

    async def run_delta_mapper(self, studio) -> dict:
        """Automated Delta Auto-Encoder Mapper (Algorithm 5.1): nudges each joint & verifies response."""
        if self.delta_running:
            return {"ok": False, "error": "Delta mapper already running"}

        self.delta_running = True
        prev_mode = studio.ik.mode
        studio.ik.mode = "manual"
        report: List[dict] = []

        try:
            studio.q_cmd = [0.0] * 12
            await asyncio.sleep(0.45)

            for idx in range(12):
                base_raw = list(studio.raw_enc)
                studio.q_cmd = [0.0] * 12
                studio.q_cmd[idx] = 0.25
                await asyncio.sleep(0.32)
                pert_raw = list(studio.raw_enc)

                deltas = [((pert_raw[m] - base_raw[m] + 2048) % 4096) - 2048 for m in range(12)]
                best_m = max(range(12), key=lambda m: abs(deltas[m]))
                max_delta = deltas[best_m]

                report.append({
                    "joint_idx": idx,
                    "joint_name": self.calibration["joints"][idx]["name"],
                    "detected_channel_idx": best_m,
                    "delta_ticks": int(max_delta),
                    "detected_polarity": 1 if max_delta >= 0 else -1,
                    "status": "OK" if abs(max_delta) >= 25 else "NO_RESPONSE",
                })

                studio.q_cmd[idx] = 0.0
                await asyncio.sleep(0.18)

            self.last_delta_report = report
            return {"ok": True, "report": report}
        finally:
            studio.q_cmd = [0.0] * 12
            studio.ik.mode = prev_mode
            self.delta_running = False

    def export_latex_table_5_2(self) -> str:
        """Generate copy-pasteable LaTeX rows for Table 5.2 in ch05_digital_twin_ik.tex."""
        limits = self.geometry["joint_limits_rad"]
        lines = []
        for i, j in enumerate(self.calibration["joints"]):
            name_tex = j["name"].replace("_", r"\_")
            mjcf_tex = name_tex.lower()
            lo, hi = limits[i]
            tca_str = f"\\texttt{{{j['tca_addr']}}}/Ch.{j['tca_ch']}"
            lines.append(
                f"{i:<2} & \\texttt{{{name_tex}}} & {j['pca_pin']} & {tca_str} & "
                f"$1500\\,\\mu\\text{{s}}$ (307) & {j['zero_offset']} & {j['direction']:+d} & "
                f"\\texttt{{{mjcf_tex}}} & ${j['sim_zero_rad']:.2f}$ & {j['sim_sign']:+d} & "
                f"$[{lo:.2f}, {hi:.2f}]$ \\\\"
            )
            if i in (2, 5, 8):
                lines.append("\\midrule")
        return "\n".join(lines)

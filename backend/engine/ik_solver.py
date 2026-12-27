"""Sprawling Spider 3-DoF Analytical IK & Procedural Animation Generator."""
import math
from typing import Dict, List, Optional, Tuple


# Corner mount geometry in body frame (+X forward, +Y left, +Z up)
# Locked 0..11 biological order: FL (0-2), BL (3-5), BR (6-8), FR (9-11)
LEG_MOUNTS = [
    {"id": "FL", "x":  0.065, "y":  0.065, "yaw0":  math.pi * 0.25, "phase": 0.0},
    {"id": "BL", "x": -0.065, "y":  0.065, "yaw0":  math.pi * 0.75, "phase": 0.5},
    {"id": "BR", "x": -0.065, "y": -0.065, "yaw0": -math.pi * 0.75, "phase": 0.0},
    {"id": "FR", "x":  0.065, "y": -0.065, "yaw0": -math.pi * 0.25, "phase": 0.5},
]


def _rot_xyz(x: float, y: float, z: float, roll: float, pitch: float, yaw: float) -> Tuple[float, float, float]:
    """Rotate a 3D point by Roll (X), Pitch (Y), Yaw (Z)."""
    cr, sr = math.cos(roll), math.sin(roll)
    cp, sp = math.cos(pitch), math.sin(pitch)
    cy, sy = math.cos(yaw), math.sin(yaw)

    # Rx(roll)
    y1 = cr * y - sr * z
    z1 = sr * y + cr * z
    x1 = x
    # Ry(pitch)
    x2 = cp * x1 + sp * z1
    z2 = -sp * x1 + cp * z1
    y2 = y1
    # Rz(yaw)
    x3 = cy * x2 - sy * y2
    y3 = sy * x2 + cy * y2
    return x3, y3, z2


class SpiderIKSolver:
    def __init__(self, geometry: dict, calibration: dict):
        self.l_coxa = float(geometry.get("hip_offset_m", 0.032))
        self.l_femur = float(geometry.get("femur_length_m", 0.115))
        self.l_tibia = float(geometry.get("tibia_length_m", 0.115))
        self.limits = geometry["joint_limits_rad"]
        self.calibration = calibration

        # Default neutral stance matches URDF 0-rad L-pose (femur horizontal, tibia vertical)
        self.default_r = self.l_coxa + self.l_femur
        self.default_z = -self.l_tibia

        # Live interactive state
        self.mode: str = "manual"  # "manual" | "ik" | "procedural"
        self.imu_leveling: bool = False
        self.imu_gain: float = 0.65

        # Body pose parameters (meters & radians)
        self.body_pose = {"x": 0.0, "y": 0.0, "z": 0.0, "roll": 0.0, "pitch": 0.0, "yaw": 0.0}

        # Omnidirectional D-curve gait parameters
        self.gait = {
            "active": False,
            "vx": 0.0,        # -1..1 normalized forward/back
            "vy": 0.0,        # -1..1 normalized left/right strafe
            "wz": 0.0,        # -1..1 normalized turn-in-place yaw
            "freq": 0.65,     # Hz (bounded to MG995 slew envelope)
            "stride_m": 0.045,
            "lift_m": 0.035,
            "stance_z": 0.0,  # Offset from neutral height
        }
        self._gait_phase = 0.0

        # Active procedural preset state
        self.preset_name: Optional[str] = None
        self.preset_params: Dict[str, float] = {}
        self._preset_t = 0.0
        self._turn_accum_deg = 0.0

    def _default_feet_world(self, z_offset: float = 0.0) -> List[Tuple[float, float, float]]:
        feet = []
        for m in LEG_MOUNTS:
            fx = m["x"] + self.default_r * math.cos(m["yaw0"])
            fy = m["y"] + self.default_r * math.sin(m["yaw0"])
            fz = self.default_z - z_offset
            feet.append((fx, fy, fz))
        return feet

    def solve_leg_local(self, lx: float, ly: float, lz: float) -> Tuple[float, float, float]:
        """Analytical 3-DoF sprawling spider leg IK returning (hip_yaw, thigh_pitch, calf_knee)."""
        # 1. Horizontal coxa yaw relative to leg radial axis (+X_local = straight outward)
        q_hip = math.atan2(ly, lx)
        r_total = math.hypot(lx, ly)
        u = max(0.015, r_total - self.l_coxa)
        v = lz  # negative below hip plane

        # 2. Clamp reach within safe annulus inside femur+tibia workspace
        d_raw = math.hypot(u, v)
        d_min = abs(self.l_femur - self.l_tibia) + 0.015
        d_max = (self.l_femur + self.l_tibia) - 0.008
        d = max(d_min, min(d_max, d_raw))

        # 3. Law of Cosines (returns 0, 0 at neutral horizontal femur + vertical tibia L-pose)
        cos_alpha = (self.l_femur ** 2 + d ** 2 - self.l_tibia ** 2) / (2.0 * self.l_femur * d)
        cos_alpha = max(-1.0, min(1.0, cos_alpha))
        alpha = math.acos(cos_alpha)
        beta = math.atan2(v, u)
        q_thigh = beta + alpha

        cos_gamma = (self.l_femur ** 2 + self.l_tibia ** 2 - d ** 2) / (2.0 * self.l_femur * self.l_tibia)
        cos_gamma = max(-1.0, min(1.0, cos_gamma))
        gamma = math.acos(cos_gamma)
        q_calf = gamma - (math.pi / 2.0)

        return q_hip, q_thigh, q_calf

    def solve_whole_body(
        self,
        feet_world: List[Tuple[float, float, float]],
        pose: Dict[str, float],
        imu_roll: float = 0.0,
        imu_pitch: float = 0.0,
    ) -> List[float]:
        """Compute all 12 URDF-ready joint angles for given world foot targets and body pose."""
        bx, by, bz = pose["x"], pose["y"], pose["z"]
        roll = pose["roll"] - (self.imu_gain * imu_roll if self.imu_leveling else 0.0)
        pitch = pose["pitch"] - (self.imu_gain * imu_pitch if self.imu_leveling else 0.0)
        yaw = pose["yaw"]

        q_out = [0.0] * 12
        for leg_idx, m in enumerate(LEG_MOUNTS):
            fx, fy, fz = feet_world[leg_idx]
            # Transform world foot into moved/tilted body frame (inverse body transform)
            dx, dy, dz = fx - bx, fy - by, fz - bz
            rx, ry, rz = _rot_xyz(dx, dy, dz, -roll, -pitch, -yaw)

            # Vector from hip mount to foot in body frame
            hx, hy, hz = rx - m["x"], ry - m["y"], rz

            # Rotate by -yaw0 into local leg radial frame (+X = straight outward along coxa)
            c0, s0 = math.cos(-m["yaw0"]), math.sin(-m["yaw0"])
            lx = c0 * hx - s0 * hy
            ly = s0 * hx + c0 * hy
            lz = hz

            q_hip, q_thigh, q_calf = self.solve_leg_local(lx, ly, lz)
            raw_leg = [q_hip, q_thigh, q_calf]
            for j in range(3):
                idx = leg_idx * 3 + j
                sign = self.calibration["joints"][idx].get("sim_sign", 1)
                val = raw_leg[j] * sign
                lo, hi = self.limits[idx]
                q_out[idx] = max(lo, min(hi, val))
        return q_out

    def _d_curve_foot_offset(self, u: float, sx: float, sy: float, lift: float) -> Tuple[float, float, float]:
        """Piecewise semi-elliptical D-curve (Dissertation Eq. 5.10)."""
        u = u % 1.0
        if u < 0.5:
            # Flat stance propulsion
            k = 0.5 * (1.0 - 4.0 * u)
            return sx * k, sy * k, 0.0
        # Elliptical swing clearance
        ang = 2.0 * math.pi * (u - 0.5)
        return -0.5 * sx * math.cos(ang), -0.5 * sy * math.cos(ang), lift * math.sin(ang)

    def _compute_walk_feet(self, vx: float, vy: float, wz: float, stride: float, lift: float, stance_z: float) -> List[Tuple[float, float, float]]:
        base_feet = self._default_feet_world(stance_z)
        moving = (abs(vx) > 0.02) or (abs(vy) > 0.02) or (abs(wz) > 0.02)
        if not moving:
            return base_feet

        feet = []
        for i, m in enumerate(LEG_MOUNTS):
            fx0, fy0, fz0 = base_feet[i]
            # Tangential step vector for pure turn-in-place yaw
            r_foot = math.hypot(fx0, fy0)
            tx = -fy0 / max(1e-4, r_foot)
            ty = fx0 / max(1e-4, r_foot)

            sx = vx * stride + wz * stride * tx
            sy = vy * stride + wz * stride * ty
            dx, dy, dz = self._d_curve_foot_offset(self._gait_phase + m["phase"], sx, sy, lift)
            feet.append((fx0 + dx, fy0 + dy, fz0 + dz))
        return feet

    def start_preset(self, name: str, params: Optional[dict] = None) -> dict:
        self.mode = "procedural"
        self.preset_name = name
        self.preset_params = params or {}
        self._preset_t = 0.0
        self._turn_accum_deg = 0.0
        return {"mode": self.mode, "preset": self.preset_name, "params": self.preset_params}

    def step(self, dt: float, imu_roll: float = 0.0, imu_pitch: float = 0.0) -> Optional[List[float]]:
        """Advance active IK / procedural controller at 50 Hz. Returns None if in manual mode."""
        if self.mode == "manual":
            return None

        if self.mode == "ik":
            if self.gait["active"]:
                self._gait_phase = (self._gait_phase + self.gait["freq"] * dt) % 1.0
                feet = self._compute_walk_feet(
                    self.gait["vx"],
                    self.gait["vy"],
                    self.gait["wz"],
                    self.gait["stride_m"],
                    self.gait["lift_m"],
                    self.gait["stance_z"],
                )
            else:
                feet = self._default_feet_world(self.gait["stance_z"])
            return self.solve_whole_body(feet, self.body_pose, imu_roll, imu_pitch)

        # --- Procedural Animation Library (Matches User Draft) ---
        self._preset_t += dt
        t = self._preset_t
        p = self.preset_params
        pose = {"x": 0.0, "y": 0.0, "z": 0.0, "roll": 0.0, "pitch": 0.0, "yaw": 0.0}
        feet = self._default_feet_world(0.0)

        if self.preset_name == "look_around":
            # {left, right, up, down} on the spot with configurable range_deg
            direction = str(p.get("direction", "left"))
            amp = math.radians(float(p.get("range_deg", 14.0)))
            ease = math.sin(min(1.0, t / 0.6) * (math.pi / 2.0))
            if direction == "left":
                pose["yaw"] = amp * ease
            elif direction == "right":
                pose["yaw"] = -amp * ease
            elif direction == "up":
                pose["pitch"] = -amp * ease
            elif direction == "down":
                pose["pitch"] = amp * ease
            elif direction == "scan":
                pose["yaw"] = amp * math.sin(t * 1.4)
                pose["pitch"] = (amp * 0.45) * math.sin(t * 0.7)

        elif self.preset_name == "front_tilt":
            # --/-- (left_high) or --\-- (right_high)
            side = 1.0 if str(p.get("direction", "left_high")) == "left_high" else -1.0
            amp = math.radians(float(p.get("range_deg", 15.0)))
            ease = math.sin(min(1.0, t / 0.5) * (math.pi / 2.0))
            pose["roll"] = side * amp * ease
            pose["pitch"] = -0.35 * amp * ease

        elif self.preset_name == "agility_orbit":
            # Revolving the body in a smooth horizontal circle with all 4 feet planted
            radius = float(p.get("radius_m", 0.028))
            freq = float(p.get("freq", 0.55))
            ang = 2.0 * math.pi * freq * t
            pose["x"] = radius * math.cos(ang)
            pose["y"] = radius * math.sin(ang)
            pose["roll"] = 0.14 * math.sin(ang)
            pose["pitch"] = 0.14 * math.cos(ang)

        elif self.preset_name == "turn_around":
            # In-place turn {left, right} for target_deg (22.5, 45, 90, ..., 360)
            direction = 1.0 if str(p.get("direction", "left")) == "left" else -1.0
            target_deg = float(p.get("target_deg", 90.0))
            freq = float(p.get("freq", 0.65))
            deg_per_cycle = 28.0  # Calibrated yaw rate per step cycle
            self._turn_accum_deg += deg_per_cycle * freq * dt
            if self._turn_accum_deg < target_deg:
                self._gait_phase = (self._gait_phase + freq * dt) % 1.0
                feet = self._compute_walk_feet(0.0, 0.0, direction, 0.045, 0.035, 0.0)
            else:
                self.preset_name = None
                self.mode = "ik"
                self.gait["active"] = False

        elif self.preset_name == "walk_dir":
            direction = str(p.get("direction", "front"))
            freq = float(p.get("freq", 0.65))
            vx, vy = 0.0, 0.0
            if direction == "front":
                vx = 1.0
            elif direction == "back":
                vx = -1.0
            elif direction == "left":
                vy = 1.0
            elif direction == "right":
                vy = -1.0
            self._gait_phase = (self._gait_phase + freq * dt) % 1.0
            feet = self._compute_walk_feet(vx, vy, 0.0, 0.045, 0.035, 0.0)

        return self.solve_whole_body(feet, pose, imu_roll, imu_pitch)
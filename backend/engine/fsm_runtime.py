"""Finite State Machine Runtime with Cosine Cross-Fading & Sensor/Hotkey Triggers."""
import json
import math
import re
from pathlib import Path
from typing import Dict, List, Optional

from engine.motion_editor import sample_clip_at


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", name.strip().lower()).strip("_")
    return slug or "fsm_graph"


class FSMRuntime:
    def __init__(self, fsms_dir: Path, limits: List[List[float]]):
        self.fsms_dir = fsms_dir
        self.fsms_dir.mkdir(parents=True, exist_ok=True)
        self.limits = limits

        self.running: bool = False
        self.active_fsm_id: Optional[str] = None
        self.graph: Optional[dict] = None

        self.active_state_id: Optional[str] = None
        self.prev_state_id: Optional[str] = None
        self.state_elapsed: float = 0.0
        self.clip_finished: bool = False

        # Cosine cross-fade state
        self.blending: bool = False
        self.blend_elapsed: float = 0.0
        self.blend_duration: float = 0.35
        self.blend_from_q: List[float] = [0.0] * 12
        self.last_output_q: List[float] = [0.0] * 12

        # Trigger & inspector telemetry
        self.pending_hotkey: Optional[str] = None
        self.pending_jump_state: Optional[str] = None
        self.last_transition: str = "None"
        self.active_edge_id: Optional[str] = None
        self.tof_min_m: float = 1.0
        self.imu_tilt_deg: float = 0.0
        self.max_slew_rad_s: float = 5.0  # Safe MG995 transition rate cap

        self._seed_starter_fsm()

    def _seed_starter_fsm(self) -> None:
        if any(self.fsms_dir.glob("*.json")):
            return
        starter = {
            "id": "demo_viva_fsm",
            "name": "Quadragon Demo FSM (Starter)",
            "initial_state": "idle_scan",
            "nodes": [
                {
                    "id": "idle_scan",
                    "position": {"x": 40, "y": 140},
                    "data": {
                        "label": "Idle Look Scan",
                        "action_type": "procedural",
                        "preset": "look_around",
                        "params": {"direction": "scan", "range_deg": 14},
                        "clip_id": "",
                    },
                },
                {
                    "id": "hifi_wave",
                    "position": {"x": 310, "y": 40},
                    "data": {
                        "label": "Hi-Fi Wave",
                        "action_type": "clip",
                        "preset": "",
                        "params": {},
                        "clip_id": "hifi_wave_starter",
                    },
                },
                {
                    "id": "agility_orbit",
                    "position": {"x": 310, "y": 150},
                    "data": {
                        "label": "Agility Revolve",
                        "action_type": "procedural",
                        "preset": "agility_orbit",
                        "params": {"radius_m": 0.028, "freq": 0.55},
                        "clip_id": "",
                    },
                },
                {
                    "id": "front_tilt",
                    "position": {"x": 310, "y": 260},
                    "data": {
                        "label": "Front Tilt (--/--)",
                        "action_type": "procedural",
                        "preset": "front_tilt",
                        "params": {"direction": "left_high", "range_deg": 15},
                        "clip_id": "",
                    },
                },
                {
                    "id": "walk_front",
                    "position": {"x": 570, "y": 150},
                    "data": {
                        "label": "Walk Forward",
                        "action_type": "procedural",
                        "preset": "walk_dir",
                        "params": {"direction": "front", "freq": 0.65},
                        "clip_id": "",
                    },
                },
            ],
            "edges": [
                {
                    "id": "e_idle_hifi_tof",
                    "source": "idle_scan",
                    "target": "hifi_wave",
                    "data": {"trigger": "tof_near", "threshold": 0.36, "hotkey": "2", "blend_sec": 0.4},
                },
                {
                    "id": "e_hifi_done",
                    "source": "hifi_wave",
                    "target": "idle_scan",
                    "data": {"trigger": "on_complete", "threshold": 0.0, "hotkey": "1", "blend_sec": 0.45},
                },
                {
                    "id": "e_idle_agility",
                    "source": "idle_scan",
                    "target": "agility_orbit",
                    "data": {"trigger": "hotkey", "threshold": 0.0, "hotkey": "3", "blend_sec": 0.35},
                },
                {
                    "id": "e_agility_idle",
                    "source": "agility_orbit",
                    "target": "idle_scan",
                    "data": {"trigger": "timeout", "threshold": 5.0, "hotkey": "1", "blend_sec": 0.4},
                },
                {
                    "id": "e_idle_tilt",
                    "source": "idle_scan",
                    "target": "front_tilt",
                    "data": {"trigger": "hotkey", "threshold": 0.0, "hotkey": "4", "blend_sec": 0.35},
                },
                {
                    "id": "e_tilt_walk",
                    "source": "front_tilt",
                    "target": "walk_front",
                    "data": {"trigger": "hotkey", "threshold": 0.0, "hotkey": "5", "blend_sec": 0.4},
                },
                {
                    "id": "e_walk_idle_tof",
                    "source": "walk_front",
                    "target": "idle_scan",
                    "data": {"trigger": "tof_near", "threshold": 0.35, "hotkey": "1", "blend_sec": 0.4},
                },
            ],
        }
        self.save_fsm(starter)

    def list_fsms(self) -> List[dict]:
        items = []
        for path in sorted(self.fsms_dir.glob("*.json")):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    g = json.load(f)
                items.append({
                    "id": g.get("id", path.stem),
                    "name": g.get("name", path.stem),
                    "node_count": len(g.get("nodes", [])),
                    "edge_count": len(g.get("edges", [])),
                })
            except Exception:
                continue
        return items

    def load_fsm(self, fsm_id: str) -> Optional[dict]:
        path = self.fsms_dir / f"{_slugify(fsm_id)}.json"
        if not path.exists():
            return None
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)

    def save_fsm(self, graph: dict) -> dict:
        fid = _slugify(graph.get("id") or graph.get("name") or "fsm_graph")
        payload = {
            "id": fid,
            "name": graph.get("name") or fid,
            "initial_state": graph.get("initial_state") or (graph["nodes"][0]["id"] if graph.get("nodes") else ""),
            "nodes": graph.get("nodes", []),
            "edges": graph.get("edges", []),
        }
        path = self.fsms_dir / f"{fid}.json"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        if self.active_fsm_id == fid:
            self.graph = payload
        return payload

    def start(self, fsm_id: str, current_q: List[float], ik_solver) -> dict:
        loaded = self.load_fsm(fsm_id)
        if not loaded or not loaded.get("nodes"):
            return {"ok": False, "error": "FSM graph not found or empty"}
        self.graph = loaded
        self.active_fsm_id = loaded["id"]
        init_id = loaded.get("initial_state") or loaded["nodes"][0]["id"]
        self.running = True
        self.last_output_q = list(current_q)
        self._enter_state(init_id, current_q, blend_sec=0.35, reason="FSM Start", edge_id=None, ik_solver=ik_solver)
        return {"ok": True, "status": self.get_status()}

    def stop(self) -> dict:
        self.running = False
        self.blending = False
        self.active_edge_id = None
        return {"ok": True, "status": self.get_status()}

    def trigger_hotkey(self, key: str) -> dict:
        self.pending_hotkey = key.strip().lower()
        return {"ok": True, "key": self.pending_hotkey}

    def jump_to_state(self, state_id: str) -> dict:
        self.pending_jump_state = state_id
        return {"ok": True, "target": state_id}

    def _find_node(self, state_id: Optional[str]) -> Optional[dict]:
        if not self.graph or not state_id:
            return None
        for n in self.graph.get("nodes", []):
            if n.get("id") == state_id:
                return n
        return None

    def _enter_state(
        self,
        new_state_id: str,
        from_q: List[float],
        blend_sec: float,
        reason: str,
        edge_id: Optional[str],
        ik_solver,
    ) -> None:
        node = self._find_node(new_state_id)
        if not node:
            return
        self.prev_state_id = self.active_state_id
        self.active_state_id = new_state_id
        self.state_elapsed = 0.0
        self.clip_finished = False
        self.blend_from_q = list(from_q)
        self.blend_duration = max(0.05, float(blend_sec))
        self.blend_elapsed = 0.0
        self.blending = True
        self.active_edge_id = edge_id
        self.last_transition = f"{self.prev_state_id or 'INIT'} -> {new_state_id} ({reason})"

        data = node.get("data", {})
        if data.get("action_type") == "procedural" and data.get("preset"):
            ik_solver.start_preset(data["preset"], data.get("params") or {})

    def _check_transitions(self, current_q: List[float], ik_solver) -> None:
        if not self.graph or not self.active_state_id:
            return

        # 1. Explicit Live Inspector manual state jump
        if self.pending_jump_state:
            target = self.pending_jump_state
            self.pending_jump_state = None
            if target != self.active_state_id and self._find_node(target):
                self._enter_state(target, current_q, 0.35, "Manual Jump", None, ik_solver)
                return

        hotkey = self.pending_hotkey
        self.pending_hotkey = None

        # 2. Evaluate outgoing edges from active state
        for edge in self.graph.get("edges", []):
            if edge.get("source") != self.active_state_id:
                continue
            ed = edge.get("data") or {}
            trig = ed.get("trigger", "hotkey")
            thresh = float(ed.get("threshold", 0.0))
            edge_key = str(ed.get("hotkey", "")).strip().lower()
            blend_sec = float(ed.get("blend_sec", 0.35))

            fired = False
            reason = trig
            # Hotkey acts both as primary trigger and as demo-day manual override on any edge
            if hotkey and edge_key and hotkey == edge_key:
                fired = True
                reason = f"Key [{hotkey}]"
            elif trig == "tof_near" and self.state_elapsed > 0.4 and self.tof_min_m <= thresh:
                fired = True
                reason = f"ToF {self.tof_min_m:.2f}m <= {thresh:.2f}m"
            elif trig == "tof_far" and self.state_elapsed > 0.4 and self.tof_min_m >= thresh:
                fired = True
                reason = f"ToF {self.tof_min_m:.2f}m >= {thresh:.2f}m"
            elif trig == "imu_tilt" and self.state_elapsed > 0.4 and self.imu_tilt_deg >= thresh:
                fired = True
                reason = f"IMU {self.imu_tilt_deg:.1f}° >= {thresh:.1f}°"
            elif trig == "timeout" and self.state_elapsed >= max(0.2, thresh):
                fired = True
                reason = f"Timeout {thresh:.1f}s"
            elif trig == "on_complete" and self.clip_finished:
                fired = True
                reason = "Clip Complete"

            if fired:
                self._enter_state(edge["target"], current_q, blend_sec, reason, edge.get("id"), ik_solver)
                return

    def step(
        self,
        dt: float,
        imu_roll: float,
        imu_pitch: float,
        tof_grid: List[float],
        ik_solver,
        rec_engine,
    ) -> Optional[List[float]]:
        if not self.running or not self.graph or not self.active_state_id:
            return None

        # Update live sensor trigger metrics (center 4x4 ToF zone for reliable hand proximity)
        if len(tof_grid) >= 64:
            center_vals = [tof_grid[r * 8 + c] for r in range(2, 6) for c in range(2, 6) if tof_grid[r * 8 + c] > 0.02]
            self.tof_min_m = min(center_vals) if center_vals else 2.0
        self.imu_tilt_deg = max(abs(math.degrees(imu_roll)), abs(math.degrees(imu_pitch)))

        self.state_elapsed += dt
        self._check_transitions(self.last_output_q, ik_solver)

        # Evaluate raw target pose for active state
        node = self._find_node(self.active_state_id)
        if not node:
            return None
        data = node.get("data", {})
        action_type = data.get("action_type", "procedural")
        q_target = list(self.last_output_q)

        if action_type == "clip" and data.get("clip_id"):
            clip = rec_engine.load_clip(data["clip_id"])
            if clip:
                dur = max(0.05, float(clip.get("duration", 1.0)))
                if clip.get("loop", False):
                    t_eval = self.state_elapsed % dur
                else:
                    if self.state_elapsed >= dur:
                        self.clip_finished = True
                    t_eval = min(self.state_elapsed, dur)
                q_target = sample_clip_at(clip, t_eval)
        elif action_type == "procedural":
            q_ik = ik_solver.step(dt, imu_roll=imu_roll, imu_pitch=imu_pitch)
            if q_ik is not None:
                q_target = q_ik
            if ik_solver.preset_name is None:
                self.clip_finished = True

        # Apply cosine cross-fade during state transition
        if self.blending:
            self.blend_elapsed += dt
            u = min(1.0, self.blend_elapsed / max(1e-4, self.blend_duration))
            w = 0.5 * (1.0 - math.cos(math.pi * u))
            q_blended = [(1.0 - w) * self.blend_from_q[i] + w * q_target[i] for i in range(12)]
            if u >= 1.0:
                self.blending = False
                self.active_edge_id = None
        else:
            q_blended = q_target

        # Per-frame MG995 slew clamp + joint limit clamp
        max_step = self.max_slew_rad_s * dt
        q_safe: List[float] = []
        for i in range(12):
            delta = q_blended[i] - self.last_output_q[i]
            stepped = self.last_output_q[i] + max(-max_step, min(max_step, delta))
            lo, hi = self.limits[i]
            q_safe.append(max(lo, min(hi, stepped)))

        self.last_output_q = q_safe
        return q_safe

    def get_status(self) -> dict:
        blend_pct = 0
        if self.blending and self.blend_duration > 0:
            blend_pct = int(min(100, round((self.blend_elapsed / self.blend_duration) * 100)))
        return {
            "running": self.running,
            "fsm_id": self.active_fsm_id,
            "active_state": self.active_state_id,
            "prev_state": self.prev_state_id,
            "active_edge_id": self.active_edge_id,
            "blending": self.blending,
            "blend_pct": blend_pct,
            "state_elapsed": round(self.state_elapsed, 2),
            "tof_min_m": round(self.tof_min_m, 3),
            "imu_tilt_deg": round(self.imu_tilt_deg, 1),
            "last_transition": self.last_transition,
        }
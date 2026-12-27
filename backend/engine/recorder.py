"""Kinesthetic Recorder, Clip Library Persistence & 50 Hz Playback Engine."""
import json
import re
import time
from pathlib import Path
from typing import Dict, List, Optional

from engine.motion_editor import evaluate_clip_curves, process_clip, sample_clip_at


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", name.strip().lower()).strip("_")
    return slug or f"clip_{int(time.time())}"


class RecorderAndClipEngine:
    def __init__(self, clips_dir: Path, limits: List[List[float]]):
        self.clips_dir = clips_dir
        self.clips_dir.mkdir(parents=True, exist_ok=True)
        self.limits = limits

        # Recording state
        self.recording_mode: Optional[str] = None  # None | "keyframe" | "continuous"
        self.capture_source: str = "q_act"         # "q_act" (Lab hand puppet) | "q_cmd" (Home test)
        self.draft_keyframes: List[dict] = []
        self._rec_t0: float = 0.0
        self._kf_step_sec: float = 0.5

        # Playback / scrubbing state
        self.playback_active: bool = False
        self.playback_clip_id: Optional[str] = None
        self.playback_clip: Optional[dict] = None
        self.playback_t: float = 0.0
        self.playback_loop: bool = True
        self.playback_speed: float = 1.0
        self._scrub_override: Optional[List[float]] = None

        self._seed_starter_clips()

    def _seed_starter_clips(self) -> None:
        """Create starter editable clips only if clips/ is empty so Graph Editor works right away."""
        if any(self.clips_dir.glob("*.json")):
            return
        starters = [
            {
                "id": "hifi_wave_starter",
                "name": "Hi-Fi Wave (Starter)",
                "category": "idle",
                "type": "keyframe",
                "fps": 50,
                "loop": False,
                "duration": 2.4,
                "keyframes": [
                    {"t": 0.0, "q": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]},
                    {"t": 0.6, "q": [0.25, -0.75, 0.55, 0.0, 0.18, -0.22, 0.0, 0.22, -0.25, -0.15, 0.15, -0.18]},
                    {"t": 1.1, "q": [0.55, -0.82, 0.72, 0.0, 0.18, -0.22, 0.0, 0.22, -0.25, -0.15, 0.15, -0.18]},
                    {"t": 1.6, "q": [0.05, -0.78, 0.60, 0.0, 0.18, -0.22, 0.0, 0.22, -0.25, -0.15, 0.15, -0.18]},
                    {"t": 2.4, "q": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]},
                ],
            },
            {
                "id": "leg_inspection_starter",
                "name": "Leg Inspection (Starter)",
                "category": "idle",
                "type": "keyframe",
                "fps": 50,
                "loop": False,
                "duration": 2.8,
                "keyframes": [
                    {"t": 0.0, "q": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]},
                    {"t": 0.7, "q": [0.0, 0.12, -0.12, 0.0, 0.18, -0.18, 0.0, 0.12, -0.12, -0.35, -0.55, 0.65]},
                    {"t": 1.4, "q": [0.0, 0.12, -0.12, 0.0, 0.18, -0.18, 0.0, 0.12, -0.12, -0.10, -0.45, 0.15]},
                    {"t": 2.1, "q": [0.0, 0.12, -0.12, 0.0, 0.18, -0.18, 0.0, 0.12, -0.12, -0.40, -0.60, 0.70]},
                    {"t": 2.8, "q": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]},
                ],
            },
        ]
        for clip in starters:
            self.save_clip(clip)

    def list_clips(self) -> List[dict]:
        items = []
        for path in sorted(self.clips_dir.glob("*.json")):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    c = json.load(f)
                items.append({
                    "id": c.get("id", path.stem),
                    "name": c.get("name", path.stem),
                    "category": c.get("category", "custom"),
                    "type": c.get("type", "keyframe"),
                    "duration": c.get("duration", 0.0),
                    "loop": c.get("loop", False),
                    "keyframe_count": len(c.get("keyframes", [])),
                })
            except Exception:
                continue
        return items

    def load_clip(self, clip_id: str) -> Optional[dict]:
        path = self.clips_dir / f"{_slugify(clip_id)}.json"
        if not path.exists():
            return None
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)

    def get_clip_with_curves(self, clip_id: str) -> Optional[dict]:
        clip = self.load_clip(clip_id)
        if not clip:
            return None
        times, dense = evaluate_clip_curves(clip, fps=50)
        return {"clip": clip, "eval_times": times, "eval_curves": dense}

    def save_clip(self, clip: dict) -> dict:
        cid = _slugify(clip.get("id") or clip.get("name") or "untitled")
        kfs = sorted(clip.get("keyframes", []), key=lambda k: float(k["t"]))
        duration = round(float(kfs[-1]["t"]), 4) if kfs else 0.0
        payload = {
            "id": cid,
            "name": clip.get("name") or cid,
            "category": clip.get("category", "custom"),
            "type": clip.get("type", "keyframe"),
            "fps": 50,
            "loop": bool(clip.get("loop", False)),
            "duration": duration,
            "keyframes": kfs,
        }
        path = self.clips_dir / f"{cid}.json"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        if self.playback_clip_id == cid:
            self.playback_clip = payload
        return payload

    def delete_clip(self, clip_id: str) -> dict:
        cid = _slugify(clip_id)
        path = self.clips_dir / f"{cid}.json"
        if self.playback_clip_id == cid:
            self.stop_playback()
        if path.exists():
            path.unlink()
            return {"deleted": True, "id": cid}
        return {"deleted": False, "id": cid}

    # --- Recording Lifecycle ---
    def start_recording(self, mode: str = "keyframe", source: str = "q_act", kf_step_sec: float = 0.5) -> dict:
        self.stop_playback()
        self.recording_mode = mode if mode in ("keyframe", "continuous") else "keyframe"
        self.capture_source = source if source in ("q_act", "q_cmd") else "q_act"
        self._kf_step_sec = max(0.05, float(kf_step_sec))
        self.draft_keyframes = []
        self._rec_t0 = time.perf_counter()
        return self.get_recorder_status()

    def add_keyframe_snapshot(self, q_act: List[float], q_cmd: List[float], t_override: Optional[float] = None) -> dict:
        if self.recording_mode != "keyframe":
            self.start_recording("keyframe", self.capture_source)
        src = q_act if self.capture_source == "q_act" else q_cmd
        if t_override is not None:
            t_val = float(t_override)
        elif not self.draft_keyframes:
            t_val = 0.0
        else:
            t_val = round(float(self.draft_keyframes[-1]["t"]) + self._kf_step_sec, 3)

        self.draft_keyframes.append({"t": t_val, "q": [round(float(v), 5) for v in src[:12]]})
        return self.get_recorder_status()

    def delete_draft_keyframe(self, index: int) -> dict:
        if 0 <= index < len(self.draft_keyframes):
            self.draft_keyframes.pop(index)
        return self.get_recorder_status()

    def capture_continuous_tick(self, q_act: List[float], q_cmd: List[float]) -> None:
        if self.recording_mode != "continuous":
            return
        src = q_act if self.capture_source == "q_act" else q_cmd
        t_rel = round(time.perf_counter() - self._rec_t0, 4)
        self.draft_keyframes.append({"t": t_rel, "q": [round(float(v), 5) for v in src[:12]]})

    def stop_and_save_recording(self, name: str, category: str = "idle", loop: bool = False, discard: bool = False) -> dict:
        mode = self.recording_mode or "keyframe"
        kfs = list(self.draft_keyframes)
        self.recording_mode = None
        self.draft_keyframes = []
        if discard or not kfs:
            return {"saved": False, "status": self.get_recorder_status()}

        saved = self.save_clip({
            "id": _slugify(name),
            "name": name.strip() or "Untitled Clip",
            "category": category,
            "type": mode,
            "loop": loop,
            "keyframes": kfs,
        })
        return {"saved": True, "clip": saved, "status": self.get_recorder_status()}

    def get_recorder_status(self) -> dict:
        return {
            "recording_mode": self.recording_mode,
            "capture_source": self.capture_source,
            "kf_step_sec": self._kf_step_sec,
            "draft_count": len(self.draft_keyframes),
            "draft_keyframes": self.draft_keyframes[-40:],  # Keep UI payload snappy
        }

    # --- Playback & Live Scrubbing ---
    def control_playback(
        self,
        action: str,
        clip_id: Optional[str] = None,
        t_sec: Optional[float] = None,
        loop: Optional[bool] = None,
        speed: Optional[float] = None,
    ) -> dict:
        if clip_id and clip_id != self.playback_clip_id:
            loaded = self.load_clip(clip_id)
            if loaded:
                self.playback_clip = loaded
                self.playback_clip_id = loaded["id"]
                self.playback_t = 0.0
                self.playback_loop = bool(loaded.get("loop", True))

        if loop is not None:
            self.playback_loop = loop
        if speed is not None:
            self.playback_speed = max(0.1, min(3.0, float(speed)))

        if action == "play" and self.playback_clip:
            self._scrub_override = None
            self.playback_active = True
        elif action == "pause":
            self.playback_active = False
        elif action == "stop":
            self.stop_playback()
        elif action == "seek" and self.playback_clip and t_sec is not None:
            self.playback_active = False
            self.playback_t = max(0.0, min(float(self.playback_clip.get("duration", 0.0)), float(t_sec)))
            self._scrub_override = sample_clip_at(self.playback_clip, self.playback_t)

        return self.get_playback_status()

    def stop_playback(self) -> None:
        self.playback_active = False
        self._scrub_override = None
        self.playback_t = 0.0

    def step_playback(self, dt: float) -> Optional[List[float]]:
        if self._scrub_override is not None:
            q = self._scrub_override
            self._scrub_override = None
            return q
        if not self.playback_active or not self.playback_clip:
            return None

        dur = max(0.02, float(self.playback_clip.get("duration", 0.0)))
        self.playback_t += dt * self.playback_speed
        if self.playback_t >= dur:
            if self.playback_loop:
                self.playback_t = self.playback_t % dur
            else:
                self.playback_t = dur
                self.playback_active = False
        return sample_clip_at(self.playback_clip, self.playback_t)

    def apply_editor_op(self, clip_id: str, op: str, params: Dict) -> Optional[dict]:
        clip = self.load_clip(clip_id)
        if not clip:
            return None
        edited = process_clip(clip, op, self.limits, params)
        saved = self.save_clip(edited)
        return self.get_clip_with_curves(saved["id"])

    def get_playback_status(self) -> dict:
        return {
            "playing": self.playback_active,
            "clip_id": self.playback_clip_id,
            "t_sec": round(self.playback_t, 3),
            "duration": round(float(self.playback_clip.get("duration", 0.0)), 3) if self.playback_clip else 0.0,
            "loop": self.playback_loop,
            "speed": self.playback_speed,
        }
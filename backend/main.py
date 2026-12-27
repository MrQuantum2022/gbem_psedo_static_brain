"""Quadragon Studio FastAPI Backend — Complete 10-Feature 50 Hz Control & Telemetry Hub."""
import asyncio
import csv
import json
import math
import time
from pathlib import Path
from typing import Dict, List, Optional, Set

import numpy as np
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

from engine.calibration_manager import CalibrationManager
from engine.fsm_runtime import FSMRuntime
from engine.ik_solver import SpiderIKSolver
from engine.recorder import RecorderAndClipEngine
from engine.tof_processor import ToFProcessor
from hardware.base_transport import BaseTransport
from hardware.mock_transport import MockSimTransport
from hardware.serial_transport import SerialTransport
from hardware.udp_transport import ESP32UDPTransport

BASE_DIR = Path(__file__).resolve().parent
CONFIG_DIR = BASE_DIR / "config"
LOGS_DIR = BASE_DIR / "storage" / "logs"
CLIPS_DIR = BASE_DIR / "storage" / "clips"
FSMS_DIR = BASE_DIR / "storage" / "fsms"
EXPORTS_DIR = BASE_DIR / "storage" / "exports"
for d in (LOGS_DIR, CLIPS_DIR, FSMS_DIR, EXPORTS_DIR):
    d.mkdir(parents=True, exist_ok=True)


def load_json(path: Path) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


class TransportConnectRequest(BaseModel):
    mode: str
    port: str = "/dev/ttyACM0"
    baudrate: int = 115200
    host: str = "192.168.4.1"


class JointCommandRequest(BaseModel):
    angles_rad: List[float]


class SafetyRequest(BaseModel):
    servo_enable: Optional[bool] = None
    estop: Optional[bool] = None


class LogToggleRequest(BaseModel):
    active: bool
    label: str = "tracking_run"


class CalibrationPatchRequest(BaseModel):
    idx: int
    patch: Dict


class CaptureZeroRequest(BaseModel):
    joint_idx: Optional[int] = None


class BodyPoseRequest(BaseModel):
    x: float = 0.0
    y: float = 0.0
    z: float = 0.0
    roll: float = 0.0
    pitch: float = 0.0
    yaw: float = 0.0
    imu_leveling: Optional[bool] = None
    imu_gain: Optional[float] = None


class GaitRequest(BaseModel):
    active: bool = False
    vx: float = 0.0
    vy: float = 0.0
    wz: float = 0.0
    freq: float = 0.65
    stride_m: float = 0.045
    lift_m: float = 0.035
    stance_z: float = 0.0


class ProceduralPresetRequest(BaseModel):
    name: str
    params: Dict = {}


class RecordStartRequest(BaseModel):
    mode: str = "keyframe"
    source: str = "q_act"
    kf_step_sec: float = 0.5


class RecordKeyframeRequest(BaseModel):
    t_override: Optional[float] = None


class RecordStopRequest(BaseModel):
    name: str = "new_clip"
    category: str = "idle"
    loop: bool = False
    discard: bool = False


class ClipSaveRequest(BaseModel):
    id: Optional[str] = None
    name: str
    category: str = "custom"
    type: str = "keyframe"
    loop: bool = False
    keyframes: List[dict]


class PlaybackRequest(BaseModel):
    action: str
    clip_id: Optional[str] = None
    t_sec: Optional[float] = None
    loop: Optional[bool] = None
    speed: Optional[float] = None


class EditorOpRequest(BaseModel):
    clip_id: str
    op: str
    params: Dict = {}


class FSMSaveRequest(BaseModel):
    id: Optional[str] = None
    name: str
    initial_state: str = ""
    nodes: List[dict]
    edges: List[dict]


class FSMControlRequest(BaseModel):
    action: str  # start | stop | hotkey | jump
    fsm_id: Optional[str] = None
    key: Optional[str] = None
    state_id: Optional[str] = None


class ToFConfigRequest(BaseModel):
    accumulating: Optional[bool] = None
    imu_compensate: Optional[bool] = None
    fov_deg: Optional[float] = None


class ToFExportRequest(BaseModel):
    format: str  # ply | obj | csv | mujoco_hfield
    label: str = "tof_scan"


class StudioController:
    def __init__(self):
        self.geometry = load_json(CONFIG_DIR / "robot_geometry.json")
        self.cal_path = CONFIG_DIR / "calibration.json"
        self.calibration = load_json(self.cal_path)
        self.limits = self.geometry["joint_limits_rad"]

        self.transport: BaseTransport = MockSimTransport(self.calibration)
        self.transport.connect()

        self.ik = SpiderIKSolver(self.geometry, self.calibration)
        self.cal_mgr = CalibrationManager(self.cal_path, self.calibration, self.geometry)
        self.rec = RecorderAndClipEngine(CLIPS_DIR, self.limits)
        self.fsm = FSMRuntime(FSMS_DIR, self.limits)
        self.tof_proc = ToFProcessor(EXPORTS_DIR)

        self.servo_enable = True
        self.estop = False
        self.q_cmd = [0.0] * 12
        self.q_act = [0.0] * 12
        self.raw_enc = [2048] * 12
        self.roll = 0.0
        self.pitch = 0.0
        self.tof_grid: List[float] = [1.0] * 64
        self.loop_hz = 50.0
        self.ws_clients: Set[WebSocket] = set()

        self.logging_active = False
        self.log_file = None
        self.log_writer = None
        self.log_path: Optional[Path] = None
        self._log_cmd_hist: List[List[float]] = []
        self._log_act_hist: List[List[float]] = []
        self._log_imu_hist: List[List[float]] = []
        self.last_log_summary: Optional[dict] = None

    def rad_to_pulses(self, q_rad: List[float]) -> List[int]:
        k_us = 2000.0 / math.pi
        pulses: List[int] = []
        for i, j in enumerate(self.calibration["joints"]):
            lo, hi = self.limits[i]
            q_safe = max(lo, min(hi, q_rad[i]))
            us = 1500.0 + j["direction"] * k_us * q_safe
            pulses.append(int(round(max(500.0, min(2500.0, us)))))
        return pulses

    def ticks_to_rad(self, raw_ticks: List[int]) -> List[float]:
        out: List[float] = []
        for i, j in enumerate(self.calibration["joints"]):
            delta = ((raw_ticks[i] - j["zero_offset"] + 2048) % 4096) - 2048
            rad = j["direction"] * (2.0 * math.pi / 4096.0) * delta + j["sim_zero_rad"]
            out.append(rad)
        return out

    def switch_transport(self, req: TransportConnectRequest) -> dict:
        self.transport.disconnect()
        if req.mode == "serial":
            self.transport = SerialTransport()
            ok = self.transport.connect(port=req.port, baudrate=req.baudrate)
        elif req.mode == "udp":
            self.transport = ESP32UDPTransport()
            ok = self.transport.connect(host=req.host)
        else:
            self.transport = MockSimTransport(self.calibration)
            ok = self.transport.connect()
        return {"ok": ok, **self.transport.get_stats()}

    def start_logging(self, label: str) -> dict:
        self.stop_logging()
        ts = time.strftime("%Y%m%d_%H%M%S")
        safe_label = "".join(c if c.isalnum() or c in "_-" else "_" for c in label)
        self.log_path = LOGS_DIR / f"{safe_label}_{ts}.csv"
        self.log_file = open(self.log_path, "w", newline="", encoding="utf-8")
        self.log_writer = csv.writer(self.log_file)
        header = (
            ["t_sec", "roll_rad", "pitch_rad"]
            + [f"cmd_{n}" for n in self.geometry["joint_order"]]
            + [f"act_{n}" for n in self.geometry["joint_order"]]
            + [f"raw_{n}" for n in self.geometry["joint_order"]]
        )
        self.log_writer.writerow(header)
        self._log_cmd_hist.clear()
        self._log_act_hist.clear()
        self._log_imu_hist.clear()
        self.logging_active = True
        return {"logging": True, "file": str(self.log_path.name)}

    def stop_logging(self) -> dict:
        if not self.logging_active:
            return {"logging": False, "summary": self.last_log_summary}
        self.logging_active = False
        if self.log_file:
            self.log_file.close()
            self.log_file = None
            self.log_writer = None

        if len(self._log_cmd_hist) > 2:
            cmd_arr = np.rad2deg(np.array(self._log_cmd_hist))
            act_arr = np.rad2deg(np.array(self._log_act_hist))
            imu_arr = np.rad2deg(np.array(self._log_imu_hist))
            err = cmd_arr - act_arr
            self.last_log_summary = {
                "file": self.log_path.name if self.log_path else "",
                "samples": int(cmd_arr.shape[0]),
                "mean_mae_deg": round(float(np.mean(np.abs(err))), 3),
                "mean_rmse_deg": round(float(np.sqrt(np.mean(err ** 2))), 3),
                "imu_roll_sd_deg": round(float(np.std(imu_arr[:, 0])), 3),
                "imu_pitch_sd_deg": round(float(np.std(imu_arr[:, 1])), 3),
            }
        return {"logging": False, "summary": self.last_log_summary}

    async def control_loop(self) -> None:
        dt = 0.02  # 50 Hz
        alpha = 0.96
        t_start = time.perf_counter()
        last_tick = t_start

        while True:
            now = time.perf_counter()
            step_dt = max(1e-4, now - last_tick)
            last_tick = now
            self.loop_hz = 0.9 * self.loop_hz + 0.1 * (1.0 / step_dt)

            # 1. Resolve active motion source: FSM > Clip Playback > IK/Procedural > Manual
            if not self.estop and not self.cal_mgr.delta_running:
                fsm_q = self.fsm.step(dt, self.roll, self.pitch, self.tof_grid, self.ik, self.rec)
                if fsm_q is not None:
                    self.q_cmd = fsm_q
                else:
                    clip_q = self.rec.step_playback(dt)
                    if clip_q is not None:
                        self.q_cmd = [
                            max(self.limits[i][0], min(self.limits[i][1], clip_q[i]))
                            for i in range(12)
                        ]
                    else:
                        ik_q = self.ik.step(dt, imu_roll=self.roll, imu_pitch=self.pitch)
                        if ik_q is not None:
                            self.q_cmd = ik_q

            # 2. Send command frame
            pulses = self.rad_to_pulses(self.q_cmd)
            self.transport.send_command(pulses, servo_enable=self.servo_enable, estop=self.estop)

            # 3. Poll latest telemetry frame
            telem = self.transport.read_telemetry()
            if telem is not None:
                self.raw_enc = telem.encoders
                self.q_act = self.ticks_to_rad(telem.encoders)

                ax, ay, az = telem.accel
                gx, gy, _ = telem.gyro
                roll_acc = math.atan2(ay, az)
                pitch_acc = math.atan2(-ax, math.sqrt(ay * ay + az * az))
                self.roll = alpha * (self.roll + gx * dt) + (1.0 - alpha) * roll_acc
                self.pitch = alpha * (self.pitch + gy * dt) + (1.0 - alpha) * pitch_acc
                if telem.tof_grid is not None:
                    self.tof_grid = telem.tof_grid
                self.tof_proc.update(self.tof_grid, self.roll, self.pitch)

            # 4. Continuous 50 Hz recorder capture
            self.rec.capture_continuous_tick(self.q_act, self.q_cmd)

            # 5. Append CSV tracking log if active
            if self.logging_active and self.log_writer is not None:
                self.log_writer.writerow(
                    [round(now - t_start, 4), round(self.roll, 5), round(self.pitch, 5)]
                    + [round(v, 5) for v in self.q_cmd]
                    + [round(v, 5) for v in self.q_act]
                    + self.raw_enc
                )
                self._log_cmd_hist.append(list(self.q_cmd))
                self._log_act_hist.append(list(self.q_act))
                self._log_imu_hist.append([self.roll, self.pitch])

            # 6. Broadcast telemetry over WebSockets
            if self.ws_clients:
                mae_deg = float(np.mean(np.abs(np.rad2deg(np.array(self.q_cmd) - np.array(self.q_act)))))
                payload = json.dumps({
                    "ts": round(now - t_start, 3),
                    "hz": round(self.loop_hz, 1),
                    "q_cmd": [round(v, 4) for v in self.q_cmd],
                    "q_act": [round(v, 4) for v in self.q_act],
                    "raw_enc": self.raw_enc,
                    "imu": {"roll": round(self.roll, 4), "pitch": round(self.pitch, 4)},
                    "tof": self.tof_grid,
                    "mae_deg": round(mae_deg, 2),
                    "servo_enable": self.servo_enable,
                    "estop": self.estop,
                    "logging": self.logging_active,
                    "control_mode": "fsm" if self.fsm.running else self.ik.mode,
                    "active_preset": self.ik.preset_name,
                    "playback": self.rec.get_playback_status(),
                    "recording_mode": self.rec.recording_mode,
                    "fsm": self.fsm.get_status(),
                    "stats": self.transport.get_stats(),
                })
                dead = []
                for ws in list(self.ws_clients):
                    try:
                        await ws.send_text(payload)
                    except Exception:
                        dead.append(ws)
                for ws in dead:
                    self.ws_clients.discard(ws)

            sleep_for = dt - (time.perf_counter() - now)
            await asyncio.sleep(max(0.001, sleep_for))


studio = StudioController()
app = FastAPI(title="Quadragon Studio API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
async def on_startup():
    asyncio.create_task(studio.control_loop())


@app.get("/api/config")
def get_config():
    return {
        "geometry": studio.geometry,
        "calibration": studio.calibration,
        "stats": studio.transport.get_stats(),
        "last_log_summary": studio.last_log_summary,
    }


@app.post("/api/transport")
def set_transport(req: TransportConnectRequest):
    return studio.switch_transport(req)


@app.post("/api/safety")
def set_safety(req: SafetyRequest):
    if req.estop is not None:
        studio.estop = req.estop
        if studio.estop:
            studio.servo_enable = False
            studio.ik.mode = "manual"
            studio.rec.stop_playback()
            studio.fsm.stop()
    if req.servo_enable is not None and not studio.estop:
        studio.servo_enable = req.servo_enable
    return {"servo_enable": studio.servo_enable, "estop": studio.estop}


@app.post("/api/joints")
def set_joints(req: JointCommandRequest):
    studio.fsm.stop()
    studio.ik.mode = "manual"
    studio.rec.stop_playback()
    if len(req.angles_rad) == 12:
        studio.q_cmd = [
            max(studio.limits[i][0], min(studio.limits[i][1], float(req.angles_rad[i])))
            for i in range(12)
        ]
    return {"q_cmd": studio.q_cmd}


@app.post("/api/log")
def toggle_log(req: LogToggleRequest):
    return studio.start_logging(req.label) if req.active else studio.stop_logging()


# --- Calibration Routes ---
@app.get("/api/calibration")
def get_calibration():
    return {"calibration": studio.calibration, "last_delta_report": studio.cal_mgr.last_delta_report}


@app.post("/api/calibration/joint")
def patch_calibration_joint(req: CalibrationPatchRequest):
    updated = studio.cal_mgr.update_joint(req.idx, req.patch)
    return {"ok": True, "joint": updated, "calibration": studio.calibration}


@app.post("/api/calibration/capture")
def capture_calibration_zero(req: CaptureZeroRequest):
    return studio.cal_mgr.capture_zero(studio.raw_enc, req.joint_idx)


@app.post("/api/calibration/neutral")
def send_neutral_1500():
    studio.fsm.stop()
    studio.ik.mode = "manual"
    studio.rec.stop_playback()
    studio.q_cmd = [0.0] * 12
    return {"ok": True, "q_cmd": studio.q_cmd}


@app.post("/api/calibration/delta-map")
async def trigger_delta_mapper():
    studio.fsm.stop()
    return await studio.cal_mgr.run_delta_mapper(studio)


@app.get("/api/calibration/latex")
def export_calibration_latex():
    return {"latex": studio.cal_mgr.export_latex_table_5_2()}


# --- Spider IK & Procedural Animation Routes ---
@app.post("/api/ik/pose")
def set_ik_pose(req: BodyPoseRequest):
    studio.fsm.stop()
    studio.rec.stop_playback()
    studio.ik.mode = "ik"
    studio.ik.preset_name = None
    studio.ik.body_pose.update({
        "x": req.x, "y": req.y, "z": req.z,
        "roll": req.roll, "pitch": req.pitch, "yaw": req.yaw,
    })
    if req.imu_leveling is not None:
        studio.ik.imu_leveling = req.imu_leveling
    if req.imu_gain is not None:
        studio.ik.imu_gain = req.imu_gain
    return {"ok": True, "body_pose": studio.ik.body_pose, "imu_leveling": studio.ik.imu_leveling}


@app.post("/api/ik/gait")
def set_ik_gait(req: GaitRequest):
    studio.fsm.stop()
    studio.rec.stop_playback()
    studio.ik.mode = "ik"
    studio.ik.preset_name = None
    studio.ik.gait.update(req.model_dump())
    return {"ok": True, "gait": studio.ik.gait}


@app.post("/api/procedural/run")
def run_procedural(req: ProceduralPresetRequest):
    studio.fsm.stop()
    studio.rec.stop_playback()
    return studio.ik.start_preset(req.name, req.params)


@app.post("/api/procedural/stop")
def stop_procedural():
    studio.fsm.stop()
    studio.rec.stop_playback()
    studio.ik.mode = "ik"
    studio.ik.preset_name = None
    studio.ik.gait["active"] = False
    studio.ik.body_pose = {"x": 0.0, "y": 0.0, "z": 0.0, "roll": 0.0, "pitch": 0.0, "yaw": 0.0}
    return {"ok": True}


# --- Recorder, Clip Library & Motion Editor Routes ---
@app.get("/api/clips")
def list_clips():
    return {"clips": studio.rec.list_clips(), "recorder": studio.rec.get_recorder_status()}


@app.get("/api/clips/{clip_id}")
def get_clip(clip_id: str):
    data = studio.rec.get_clip_with_curves(clip_id)
    if not data:
        raise HTTPException(status_code=404, detail="Clip not found")
    return {**data, "limits": studio.limits}


@app.post("/api/clips/save")
def save_clip(req: ClipSaveRequest):
    saved = studio.rec.save_clip(req.model_dump())
    return studio.rec.get_clip_with_curves(saved["id"])


@app.delete("/api/clips/{clip_id}")
def delete_clip(clip_id: str):
    return studio.rec.delete_clip(clip_id)


@app.post("/api/recorder/start")
def start_recording(req: RecordStartRequest):
    studio.fsm.stop()
    return studio.rec.start_recording(req.mode, req.source, req.kf_step_sec)


@app.post("/api/recorder/keyframe")
def snap_keyframe(req: RecordKeyframeRequest):
    return studio.rec.add_keyframe_snapshot(studio.q_act, studio.q_cmd, req.t_override)


@app.delete("/api/recorder/keyframe/{idx}")
def delete_draft_kf(idx: int):
    return studio.rec.delete_draft_keyframe(idx)


@app.post("/api/recorder/stop")
def stop_recording(req: RecordStopRequest):
    return studio.rec.stop_and_save_recording(req.name, req.category, req.loop, req.discard)


@app.post("/api/playback/control")
def playback_control(req: PlaybackRequest):
    if req.action in ("play", "seek"):
        studio.fsm.stop()
        studio.ik.mode = "manual"
    return studio.rec.control_playback(req.action, req.clip_id, req.t_sec, req.loop, req.speed)


@app.post("/api/editor/process")
def editor_process(req: EditorOpRequest):
    res = studio.rec.apply_editor_op(req.clip_id, req.op, req.params)
    if not res:
        raise HTTPException(status_code=404, detail="Clip not found")
    return {**res, "limits": studio.limits}


# --- FSM Builder & Live Inspector Routes ---
@app.get("/api/fsm")
def list_fsms():
    return {"fsms": studio.fsm.list_fsms(), "status": studio.fsm.get_status()}


@app.get("/api/fsm/{fsm_id}")
def get_fsm(fsm_id: str):
    g = studio.fsm.load_fsm(fsm_id)
    if not g:
        raise HTTPException(status_code=404, detail="FSM not found")
    return {"graph": g, "status": studio.fsm.get_status()}


@app.post("/api/fsm/save")
def save_fsm(req: FSMSaveRequest):
    saved = studio.fsm.save_fsm(req.model_dump())
    return {"ok": True, "graph": saved}


@app.post("/api/fsm/control")
def control_fsm(req: FSMControlRequest):
    if req.action == "start":
        studio.rec.stop_playback()
        return studio.fsm.start(req.fsm_id or "demo_viva_fsm", studio.q_cmd, studio.ik)
    if req.action == "stop":
        return studio.fsm.stop()
    if req.action == "hotkey" and req.key:
        return studio.fsm.trigger_hotkey(req.key)
    if req.action == "jump" and req.state_id:
        return studio.fsm.jump_to_state(req.state_id)
    return {"ok": False, "error": "Invalid FSM action"}


# --- 3D ToF Point Cloud & Export Routes ---
@app.get("/api/tof/status")
def get_tof_status():
    return {
        "status": studio.tof_proc.get_status(),
        "points": studio.tof_proc.get_active_points()[-1024:],
    }


@app.post("/api/tof/config")
def set_tof_config(req: ToFConfigRequest):
    if req.accumulating is not None:
        studio.tof_proc.accumulating = req.accumulating
    if req.imu_compensate is not None:
        studio.tof_proc.imu_compensate = req.imu_compensate
    if req.fov_deg is not None:
        studio.tof_proc.fov_deg = max(20.0, min(90.0, float(req.fov_deg)))
    return studio.tof_proc.get_status()


@app.post("/api/tof/clear")
def clear_tof_scan():
    return studio.tof_proc.clear_scan()


@app.post("/api/tof/export")
def export_tof(req: ToFExportRequest):
    return studio.tof_proc.export(req.format, req.label)


@app.get("/api/tof/download/{filename}")
def download_tof_export(filename: str):
    safe_name = Path(filename).name
    fpath = EXPORTS_DIR / safe_name
    if not fpath.exists():
        raise HTTPException(status_code=404, detail="Export file not found")
    return FileResponse(path=fpath, filename=safe_name)


@app.websocket("/ws")
async def telemetry_ws(ws: WebSocket):
    await ws.accept()
    studio.ws_clients.add(ws)
    try:
        while True:
            msg = await ws.receive_text()
            data = json.loads(msg)
            if data.get("type") == "set_joints" and len(data.get("angles", [])) == 12:
                studio.fsm.stop()
                studio.ik.mode = "manual"
                studio.rec.stop_playback()
                studio.q_cmd = [
                    max(studio.limits[i][0], min(studio.limits[i][1], float(data["angles"][i])))
                    for i in range(12)
                ]
    except WebSocketDisconnect:
        studio.ws_clients.discard(ws)
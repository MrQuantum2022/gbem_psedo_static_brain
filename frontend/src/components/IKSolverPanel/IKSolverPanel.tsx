import React, { useState } from "react";
import { Compass, RotateCw, RotateCcw, Square, Activity, Move } from "lucide-react";
import { apiPost } from "../../services/wsClient";

const TURN_ANGLES = [22.5, 45, 90, 135, 180, 270, 360];

export const IKSolverPanel: React.FC = () => {
  // 6-DoF Body Pose state
  const [pose, setPose] = useState({ x: 0, y: 0, z: 0, roll: 0, pitch: 0, yaw: 0 });
  const [imuLeveling, setImuLeveling] = useState(false);

  // Gait state
  const [gaitFreq, setGaitFreq] = useState(0.65);
  const [gaitLift, setGaitLift] = useState(0.035);
  const [gaitStride, setGaitStride] = useState(0.045);

  // Procedural config state (Matches User's Animation Library Draft)
  const [lookRangeDeg, setLookRangeDeg] = useState(14);
  const [tiltRangeDeg, setTiltRangeDeg] = useState(15);
  const [turnDeg, setTurnDeg] = useState(90);
  const [orbitRadius, setOrbitRadius] = useState(0.028);

  const pushPose = async (nextPose = pose, nextImu = imuLeveling) => {
    setPose(nextPose);
    setImuLeveling(nextImu);
    await apiPost("/api/ik/pose", {
      x: nextPose.x,
      y: nextPose.y,
      z: nextPose.z,
      roll: (nextPose.roll * Math.PI) / 180,
      pitch: (nextPose.pitch * Math.PI) / 180,
      yaw: (nextPose.yaw * Math.PI) / 180,
      imu_leveling: nextImu,
    });
  };

  const runWalk = async (vx: number, vy: number, wz: number) => {
    await apiPost("/api/ik/gait", {
      active: vx !== 0 || vy !== 0 || wz !== 0,
      vx,
      vy,
      wz,
      freq: gaitFreq,
      stride_m: gaitStride,
      lift_m: gaitLift,
      stance_z: pose.z,
    });
  };

  const runPreset = async (name: string, params: Record<string, unknown> = {}) => {
    await apiPost("/api/procedural/run", { name, params });
  };

  const stopAll = async () => {
    setPose({ x: 0, y: 0, z: 0, roll: 0, pitch: 0, yaw: 0 });
    await apiPost("/api/procedural/stop", {});
  };

  return (
    <div className="space-y-4 text-xs">
      {/* Global Stop & IMU Stabilization */}
      <div className="flex items-center justify-between gap-2">
        <button
          onClick={() => pushPose(pose, !imuLeveling)}
          className={`px-3 py-1.5 rounded border font-semibold flex items-center gap-1.5 ${
            imuLeveling
              ? "bg-emerald-600/25 border-emerald-500 text-emerald-300"
              : "bg-slate-800 border-slate-700 text-slate-300"
          }`}
        >
          <Activity className="w-3.5 h-3.5" /> IMU Auto-Level: {imuLeveling ? "ON" : "OFF"}
        </button>

        <button
          onClick={stopAll}
          className="px-3 py-1.5 rounded bg-rose-600/25 hover:bg-rose-600/40 border border-rose-500 text-rose-300 font-semibold flex items-center gap-1"
        >
          <Square className="w-3.5 h-3.5" /> Reset / Stand Neutral
        </button>
      </div>

      {/* 1. Procedural Walk (Omnidirectional D-Curve) */}
      <div className="p-2.5 rounded bg-slate-950/70 border border-slate-800 space-y-2">
        <div className="font-semibold text-amber-400 flex items-center gap-1.5">
          <Move className="w-3.5 h-3.5" /> 1. Omnidirectional D-Curve Walk
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <button onClick={() => runWalk(0.7, 0.7, 0)} className="py-1.5 bg-slate-800 hover:bg-slate-700 rounded">↖ Diag FL</button>
          <button onClick={() => runWalk(1, 0, 0)} className="py-1.5 bg-sky-700 hover:bg-sky-600 rounded font-semibold">↑ Front</button>
          <button onClick={() => runWalk(0.7, -0.7, 0)} className="py-1.5 bg-slate-800 hover:bg-slate-700 rounded">↗ Diag FR</button>
          <button onClick={() => runWalk(0, 1, 0)} className="py-1.5 bg-sky-700 hover:bg-sky-600 rounded font-semibold">← Left</button>
          <button onClick={() => runWalk(0, 0, 0)} className="py-1.5 bg-rose-900/70 hover:bg-rose-800 rounded font-semibold">STOP</button>
          <button onClick={() => runWalk(0, -1, 0)} className="py-1.5 bg-sky-700 hover:bg-sky-600 rounded font-semibold">→ Right</button>
          <button onClick={() => runWalk(-0.7, 0.7, 0)} className="py-1.5 bg-slate-800 hover:bg-slate-700 rounded">↙ Diag BL</button>
          <button onClick={() => runWalk(-1, 0, 0)} className="py-1.5 bg-sky-700 hover:bg-sky-600 rounded font-semibold">↓ Back</button>
          <button onClick={() => runWalk(-0.7, -0.7, 0)} className="py-1.5 bg-slate-800 hover:bg-slate-700 rounded">↘ Diag BR</button>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-1 font-mono text-[10px]">
          <label className="space-y-0.5">
            <span>Freq: {gaitFreq.toFixed(2)} Hz</span>
            <input type="range" min={0.4} max={0.9} step={0.05} value={gaitFreq} onChange={(e) => setGaitFreq(parseFloat(e.target.value))} className="w-full accent-sky-400" />
          </label>
          <label className="space-y-0.5">
            <span>Stride: {(gaitStride * 100).toFixed(1)} cm</span>
            <input type="range" min={0.02} max={0.07} step={0.005} value={gaitStride} onChange={(e) => setGaitStride(parseFloat(e.target.value))} className="w-full accent-sky-400" />
          </label>
          <label className="space-y-0.5">
            <span>Lift: {(gaitLift * 100).toFixed(1)} cm</span>
            <input type="range" min={0.015} max={0.06} step={0.005} value={gaitLift} onChange={(e) => setGaitLift(parseFloat(e.target.value))} className="w-full accent-sky-400" />
          </label>
        </div>
      </div>

      {/* 2. Look Around & Front Body Tilt */}
      <div className="grid grid-cols-2 gap-2">
        <div className="p-2.5 rounded bg-slate-950/70 border border-slate-800 space-y-2">
          <div className="font-semibold text-amber-400 flex items-center gap-1">
            <Compass className="w-3.5 h-3.5" /> 2. Look Around ({lookRangeDeg}°)
          </div>
          <input type="range" min={5} max={25} step={1} value={lookRangeDeg} onChange={(e) => setLookRangeDeg(parseInt(e.target.value))} className="w-full accent-amber-400" />
          <div className="grid grid-cols-2 gap-1">
            {["left", "right", "up", "down"].map((dir) => (
              <button key={dir} onClick={() => runPreset("look_around", { direction: dir, range_deg: lookRangeDeg })} className="py-1 bg-slate-800 hover:bg-slate-700 rounded capitalize">
                {dir}
              </button>
            ))}
          </div>
          <button onClick={() => runPreset("look_around", { direction: "scan", range_deg: lookRangeDeg })} className="w-full py-1 bg-amber-600/25 border border-amber-500/60 text-amber-300 rounded">
            Continuous Scan
          </button>
        </div>

        <div className="p-2.5 rounded bg-slate-950/70 border border-slate-800 space-y-2">
          <div className="font-semibold text-amber-400">3. Front Tilt ({tiltRangeDeg}°) & Agility</div>
          <input type="range" min={5} max={24} step={1} value={tiltRangeDeg} onChange={(e) => setTiltRangeDeg(parseInt(e.target.value))} className="w-full accent-amber-400" />
          <div className="grid grid-cols-2 gap-1">
            <button onClick={() => runPreset("front_tilt", { direction: "left_high", range_deg: tiltRangeDeg })} className="py-1 bg-slate-800 hover:bg-slate-700 rounded font-mono">
              --/--
            </button>
            <button onClick={() => runPreset("front_tilt", { direction: "right_high", range_deg: tiltRangeDeg })} className="py-1 bg-slate-800 hover:bg-slate-700 rounded font-mono">
              --\--
            </button>
          </div>
          <div className="pt-1 border-t border-slate-800 space-y-1">
            <span className="text-[10px] font-mono text-slate-400">Orbit Radius: {(orbitRadius * 100).toFixed(1)} cm</span>
            <input type="range" min={0.015} max={0.045} step={0.003} value={orbitRadius} onChange={(e) => setOrbitRadius(parseFloat(e.target.value))} className="w-full accent-emerald-400" />
            <button onClick={() => runPreset("agility_orbit", { radius_m: orbitRadius, freq: 0.55 })} className="w-full py-1 bg-emerald-600/25 border border-emerald-500/60 text-emerald-300 rounded">
              Agility Body Revolve
            </button>
          </div>
        </div>
      </div>

      {/* 4. Turn Around (On Spot 22.5 - 360 deg) */}
      <div className="p-2.5 rounded bg-slate-950/70 border border-slate-800 space-y-2">
        <div className="font-semibold text-amber-400">4. Turn Around On Spot ({turnDeg}°)</div>
        <div className="flex flex-wrap gap-1">
          {TURN_ANGLES.map((deg) => (
            <button
              key={deg}
              onClick={() => setTurnDeg(deg)}
              className={`px-2 py-0.5 rounded font-mono text-[11px] ${
                turnDeg === deg ? "bg-amber-500 text-slate-950 font-bold" : "bg-slate-800 text-slate-300"
              }`}
            >
              {deg}°
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => runPreset("turn_around", { direction: "left", target_deg: turnDeg, freq: gaitFreq })} className="py-1.5 bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500 text-indigo-200 rounded flex items-center justify-center gap-1">
            <RotateCcw className="w-3.5 h-3.5" /> Turn Left {turnDeg}°
          </button>
          <button onClick={() => runPreset("turn_around", { direction: "right", target_deg: turnDeg, freq: gaitFreq })} className="py-1.5 bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500 text-indigo-200 rounded flex items-center justify-center gap-1">
            <RotateCw className="w-3.5 h-3.5" /> Turn Right {turnDeg}°
          </button>
        </div>
      </div>

      {/* 5. Direct 6-DoF Whole-Body IK Sliders */}
      <div className="p-2.5 rounded bg-slate-950/70 border border-slate-800 space-y-1.5">
        <div className="font-semibold text-slate-300">5. Direct 6-DoF Whole-Body IK Pose</div>
        {[
          { k: "x", label: "Shift X (m)", min: -0.04, max: 0.04, step: 0.002 },
          { k: "y", label: "Shift Y (m)", min: -0.04, max: 0.04, step: 0.002 },
          { k: "z", label: "Height Z (m)", min: -0.05, max: 0.04, step: 0.002 },
          { k: "roll", label: "Roll (°)", min: -20, max: 20, step: 1 },
          { k: "pitch", label: "Pitch (°)", min: -20, max: 20, step: 1 },
          { k: "yaw", label: "Yaw (°)", min: -25, max: 25, step: 1 },
        ].map(({ k, label, min, max, step }) => (
          <div key={k} className="grid grid-cols-[88px_1fr_44px] items-center gap-2 font-mono text-[11px]">
            <span className="text-slate-400">{label}</span>
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={(pose as any)[k]}
              onChange={(e) => pushPose({ ...pose, [k]: parseFloat(e.target.value) })}
              className="accent-cyan-400"
            />
            <span className="text-right text-cyan-300">{(pose as any)[k]}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
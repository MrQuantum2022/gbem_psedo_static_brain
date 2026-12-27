import React, { useState } from "react";
import { ShieldAlert, Wifi, Usb, Cpu, CircleDot, Square, RotateCcw } from "lucide-react";
import { apiPost, sendJointsWS } from "../../services/wsClient";
import { useStudioStore } from "../../store/useStudioStore";

const JOINT_NAMES = [
  "FL_hip", "FL_thigh", "FL_calf",
  "BL_hip", "BL_thigh", "BL_calf",
  "BR_hip", "BR_thigh", "BR_calf",
  "FR_hip", "FR_thigh", "FR_calf",
];

export const TopStatusBar: React.FC = () => {
  const { hud, wsConnected, setLastLogSummary } = useStudioStore();
  const [mode, setMode] = useState("mock");
  const [target, setTarget] = useState("/dev/ttyACM0");

  const handleConnect = async (newMode: string) => {
    setMode(newMode);
    const body =
      newMode === "serial"
        ? { mode: "serial", port: target, baudrate: 115200 }
        : newMode === "udp"
        ? { mode: "udp", host: target.includes(".") ? target : "192.168.4.1" }
        : { mode: "mock" };
    await apiPost("/api/transport", body);
  };

  const toggleEstop = async () => {
    await apiPost("/api/safety", { estop: !hud.estop });
  };

  const toggleServos = async () => {
    await apiPost("/api/safety", { servo_enable: !hud.servo_enable });
  };

  const toggleCsvLog = async () => {
    const res = await apiPost("/api/log", { active: !hud.logging, label: "lab_tracking" });
    if (res.summary) setLastLogSummary(res.summary);
  };

  return (
    <header className="h-14 px-4 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="font-bold tracking-wide text-amber-400">QUADRAGON STUDIO</span>
        <span className={`text-xs px-2 py-0.5 rounded font-mono ${wsConnected ? "bg-emerald-500/20 text-emerald-300" : "bg-red-500/20 text-red-300"}`}>
          {wsConnected ? `${hud.hz.toFixed(0)} Hz` : "OFFLINE"}
        </span>
        <span className="text-xs font-mono text-slate-400">
          DROP: {hud.stats.dropped_packets}
        </span>
      </div>

      {/* Transport Switcher: Mock / USB Serial / ESP32 Wi-Fi UDP */}
      <div className="flex items-center gap-2 text-xs">
        <div className="flex rounded overflow-hidden border border-slate-700">
          {[
            { id: "mock", label: "Mock Sim", icon: Cpu },
            { id: "serial", label: "USB Serial", icon: Usb },
            { id: "udp", label: "ESP32 Wi-Fi", icon: Wifi },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => handleConnect(id)}
              className={`px-2.5 py-1.5 flex items-center gap-1 ${
                hud.stats.transport === id ? "bg-sky-600 text-white" : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </div>
        {mode !== "mock" && (
          <input
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={mode === "serial" ? "/dev/ttyACM0" : "192.168.4.1"}
            className="w-32 px-2 py-1 bg-slate-950 border border-slate-700 rounded font-mono text-xs"
          />
        )}
      </div>

      {/* Safety & CSV Telemetry Controls */}
      <div className="flex items-center gap-2">
        <button
          onClick={toggleCsvLog}
          className={`px-3 py-1.5 rounded text-xs font-semibold flex items-center gap-1.5 border ${
            hud.logging
              ? "bg-rose-600/20 border-rose-500 text-rose-300 animate-pulse"
              : "bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
          }`}
        >
          {hud.logging ? <Square className="w-3.5 h-3.5" /> : <CircleDot className="w-3.5 h-3.5 text-rose-400" />}
          {hud.logging ? "Stop CSV Log" : "Record CSV"}
        </button>

        <button
          onClick={toggleServos}
          disabled={hud.estop}
          className={`px-3 py-1.5 rounded text-xs font-semibold border ${
            hud.servo_enable
              ? "bg-emerald-600/20 border-emerald-500 text-emerald-300"
              : "bg-amber-600/20 border-amber-500 text-amber-300"
          }`}
        >
          Servos: {hud.servo_enable ? "POWERED" : "FREE (REC SAFE)"}
        </button>

        <button
          onClick={toggleEstop}
          className={`px-3.5 py-1.5 rounded text-xs font-bold flex items-center gap-1.5 ${
            hud.estop ? "bg-amber-500 text-slate-950" : "bg-red-600 hover:bg-red-500 text-white"
          }`}
        >
          <ShieldAlert className="w-4 h-4" />
          {hud.estop ? "RELEASE E-STOP" : "E-STOP"}
        </button>
      </div>
    </header>
  );
};

export const CommandCenterPanel: React.FC = () => {
  const { hud, lastLogSummary } = useStudioStore();
  const [targets, setTargets] = useState<number[]>(new Array(12).fill(0));

  const updateJoint = (idx: number, val: number) => {
    const next = [...targets];
    next[idx] = val;
    setTargets(next);
    sendJointsWS(next);
  };

  const applyPreset = (pose: number[]) => {
    setTargets(pose);
    sendJointsWS(pose);
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap gap-2">
        <button onClick={() => applyPreset(new Array(12).fill(0))} className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded border border-slate-700 flex items-center gap-1">
          <RotateCcw className="w-3.5 h-3.5" /> Neutral 1500µs
        </button>
        <button onClick={() => applyPreset([0, 0.35, -0.65, 0, 0.35, -0.65, 0, 0.35, -0.65, 0, 0.35, -0.65])} className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded border border-slate-700">
          Crouch Test
        </button>
        <button onClick={() => applyPreset([0.2, -0.7, 0.4, 0, 0.3, -0.5, 0, 0.3, -0.5, -0.15, 0.25, -0.45])} className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded border border-slate-700">
          Wave Hi Pose
        </button>
      </div>

      {lastLogSummary && (
        <div className="p-2.5 rounded bg-emerald-950/50 border border-emerald-700/60 font-mono text-[11px] space-y-0.5">
          <div className="font-semibold text-emerald-300">Last CSV Saved: {String(lastLogSummary.file)}</div>
          <div>
            Samples: {String(lastLogSummary.samples)} | MAE: <strong>{String(lastLogSummary.mean_mae_deg)}°</strong> | RMSE:{" "}
            <strong>{String(lastLogSummary.mean_rmse_deg)}°</strong> | IMU SD (R/P): {String(lastLogSummary.imu_roll_sd_deg)}° /{" "}
            {String(lastLogSummary.imu_pitch_sd_deg)}°
          </div>
        </div>
      )}

      <div className="space-y-1.5 max-h-[58vh] overflow-y-auto pr-1">
        {JOINT_NAMES.map((name, i) => (
          <div key={name} className="grid grid-cols-[78px_1fr_52px_48px] items-center gap-2 bg-slate-900/70 px-2 py-1 rounded border border-slate-800">
            <span className="font-mono text-slate-300">{i}:{name}</span>
            <input
              type="range"
              min={-1.2}
              max={1.2}
              step={0.01}
              value={targets[i]}
              onChange={(e) => updateJoint(i, parseFloat(e.target.value))}
              className="accent-amber-400"
            />
            <span className="font-mono text-right text-cyan-300">{(hud.q_act[i] * 57.3).toFixed(0)}°</span>
            <span className="font-mono text-right text-slate-500">{hud.raw_enc[i]}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
import React, { useEffect, useState } from "react";
import { Crosshair, Copy, Check, Zap, RotateCcw } from "lucide-react";
import { apiGet, apiPost } from "../../services/wsClient";
import { useStudioStore } from "../../store/useStudioStore";

interface JointCal {
  idx: number;
  name: string;
  pca_pin: number;
  tca_addr: string;
  tca_ch: number;
  zero_offset: number;
  direction: number;
  sim_sign: number;
  sim_zero_rad: number;
}

export const CalibrationPanel: React.FC = () => {
  const { hud } = useStudioStore();
  const [joints, setJoints] = useState<JointCal[]>([]);
  const [deltaBusy, setDeltaBusy] = useState(false);
  const [deltaReport, setDeltaReport] = useState<any[]>([]);
  const [copiedTex, setCopiedTex] = useState(false);

  const loadCal = async () => {
    const res = await apiGet("/api/calibration");
    setJoints(res.calibration.joints || []);
    setDeltaReport(res.last_delta_report || []);
  };

  useEffect(() => {
    loadCal();
  }, []);

  const captureZero = async (jointIdx?: number) => {
    const res = await apiPost("/api/calibration/capture", {
      joint_idx: jointIdx === undefined ? null : jointIdx,
    });
    setJoints(res.joints || []);
  };

  const toggleSign = async (j: JointCal, field: "direction" | "sim_sign") => {
    const res = await apiPost("/api/calibration/joint", {
      idx: j.idx,
      patch: { [field]: j[field] * -1 },
    });
    setJoints(res.calibration.joints);
  };

  const runDeltaMapper = async () => {
    setDeltaBusy(true);
    try {
      const res = await apiPost("/api/calibration/delta-map", {});
      if (res.report) setDeltaReport(res.report);
    } finally {
      setDeltaBusy(false);
    }
  };

  const copyLatex = async () => {
    const res = await apiGet("/api/calibration/latex");
    await navigator.clipboard.writeText(res.latex || "");
    setCopiedTex(true);
    setTimeout(() => setCopiedTex(false), 2000);
  };

  return (
    <div className="space-y-3 text-xs">
      {/* Top Action Bar */}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => apiPost("/api/calibration/neutral", {})}
          className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 flex items-center gap-1"
        >
          <RotateCcw className="w-3.5 h-3.5 text-sky-400" /> Send 1500µs (307)
        </button>

        <button
          onClick={() => captureZero()}
          className="px-2.5 py-1.5 rounded bg-amber-600/25 hover:bg-amber-600/40 border border-amber-500 text-amber-300 font-semibold flex items-center gap-1"
        >
          <Crosshair className="w-3.5 h-3.5" /> Shadow Mode: Capture All Zeros
        </button>

        <button
          onClick={runDeltaMapper}
          disabled={deltaBusy}
          className="px-2.5 py-1.5 rounded bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500 text-indigo-300 flex items-center gap-1 disabled:opacity-50"
        >
          <Zap className="w-3.5 h-3.5" /> {deltaBusy ? "Scanning 12 Joints..." : "Run Delta Mapper"}
        </button>

        <button
          onClick={copyLatex}
          className="px-2.5 py-1.5 rounded bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500 text-emerald-300 flex items-center gap-1"
        >
          {copiedTex ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copiedTex ? "Copied Table 5.2!" : "Copy LaTeX Table 5.2"}
        </button>
      </div>

      {/* Live 12-Joint Calibration Matrix */}
      <div className="border border-slate-800 rounded overflow-hidden">
        <table className="w-full text-[11px] font-mono">
          <thead className="bg-slate-950 text-slate-400">
            <tr>
              <th className="p-1.5 text-left">Joint</th>
              <th className="p-1.5">PCA / TCA</th>
              <th className="p-1.5">Live Raw</th>
              <th className="p-1.5">Zero</th>
              <th className="p-1.5">Angle</th>
              <th className="p-1.5">HW ±</th>
              <th className="p-1.5">Sim ±</th>
              <th className="p-1.5">Set</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {joints.map((j) => (
              <tr key={j.idx} className="hover:bg-slate-800/40">
                <td className="p-1.5 text-slate-200">{j.idx}:{j.name}</td>
                <td className="p-1.5 text-center text-slate-400">
                  P{j.pca_pin} · {j.tca_addr}/{j.tca_ch}
                </td>
                <td className="p-1.5 text-center text-amber-300">{hud.raw_enc[j.idx]}</td>
                <td className="p-1.5 text-center text-slate-300">{j.zero_offset}</td>
                <td className="p-1.5 text-center text-cyan-300">
                  {(hud.q_act[j.idx] * 57.3).toFixed(1)}°
                </td>
                <td className="p-1.5 text-center">
                  <button
                    onClick={() => toggleSign(j, "direction")}
                    className={`px-1.5 py-0.5 rounded ${j.direction > 0 ? "bg-emerald-900/60 text-emerald-300" : "bg-rose-900/60 text-rose-300"}`}
                  >
                    {j.direction > 0 ? "+1" : "-1"}
                  </button>
                </td>
                <td className="p-1.5 text-center">
                  <button
                    onClick={() => toggleSign(j, "sim_sign")}
                    className={`px-1.5 py-0.5 rounded ${j.sim_sign > 0 ? "bg-sky-900/60 text-sky-300" : "bg-purple-900/60 text-purple-300"}`}
                  >
                    {j.sim_sign > 0 ? "+1" : "-1"}
                  </button>
                </td>
                <td className="p-1.5 text-center">
                  <button
                    onClick={() => captureZero(j.idx)}
                    className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-amber-600/40 border border-slate-700 text-[10px]"
                  >
                    Zero
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Delta Auto-Encoder Mapper Diagnostic Output */}
      {deltaReport.length > 0 && (
        <div className="p-2 rounded bg-slate-950 border border-slate-800 space-y-1">
          <div className="font-semibold text-indigo-300">Delta Auto-Encoder Mapper Results</div>
          <div className="grid grid-cols-3 gap-1 font-mono text-[10px]">
            {deltaReport.map((r) => (
              <div
                key={r.joint_idx}
                className={`px-1.5 py-1 rounded border ${
                  r.status === "OK"
                    ? "border-emerald-800 bg-emerald-950/40 text-emerald-300"
                    : "border-rose-800 bg-rose-950/40 text-rose-300"
                }`}
              >
                {r.joint_name}: Δ{r.delta_ticks} ({r.status})
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
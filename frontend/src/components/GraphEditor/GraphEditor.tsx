import React, { useEffect, useRef, useState } from "react";
import {
  Play,
  Pause,
  Square,
  Save,
  Sparkles,
  FlipHorizontal2,
  Repeat,
  ShieldAlert,
  Scissors,
  Gauge,
} from "lucide-react";
import { apiGet, apiPost } from "../../services/wsClient";
import { useStudioStore } from "../../store/useStudioStore";

const JOINT_META = [
  { name: "FL_hip",   leg: "FL", color: "#ef4444" },
  { name: "FL_thigh", leg: "FL", color: "#f97316" },
  { name: "FL_calf",  leg: "FL", color: "#facc15" },
  { name: "BL_hip",   leg: "BL", color: "#22c55e" },
  { name: "BL_thigh", leg: "BL", color: "#10b981" },
  { name: "BL_calf",  leg: "BL", color: "#14b8a6" },
  { name: "BR_hip",   leg: "BR", color: "#06b6d4" },
  { name: "BR_thigh", leg: "BR", color: "#3b82f6" },
  { name: "BR_calf",  leg: "BR", color: "#6366f1" },
  { name: "FR_hip",   leg: "FR", color: "#a855f7" },
  { name: "FR_thigh", leg: "FR", color: "#ec4899" },
  { name: "FR_calf",  leg: "FR", color: "#f43f5e" },
];

interface Keyframe {
  t: number;
  q: number[];
}

interface ClipData {
  id: string;
  name: string;
  category: string;
  type: string;
  loop: boolean;
  duration: number;
  keyframes: Keyframe[];
}

const PAD_L = 42;
const PAD_R = 14;
const PAD_T = 22;
const PAD_B = 24;
const Y_MIN = -1.5;
const Y_MAX = 1.5;

export const GraphEditor: React.FC = () => {
  const { selectedClipId, setSelectedClipId, hud } = useStudioStore();
  const [clipList, setClipList] = useState<Array<{ id: string; name: string }>>([]);
  const [clip, setClip] = useState<ClipData | null>(null);
  const [evalTimes, setEvalTimes] = useState<number[]>([]);
  const [evalCurves, setEvalCurves] = useState<number[][]>([]);
  const [limits, setLimits] = useState<number[][]>(new Array(12).fill([-1.2, 1.2]));
  const [visibleJoints, setVisibleJoints] = useState<boolean[]>([
    true, true, true, false, false, false, false, false, false, false, false, false,
  ]);
  const [activeJoint, setActiveJoint] = useState<number>(1);
  const [scrubT, setScrubT] = useState<number>(0);
  const [dirty, setDirty] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ kind: "none" | "kf" | "playhead"; kfIdx: number; jointIdx: number }>({
    kind: "none",
    kfIdx: -1,
    jointIdx: -1,
  });

  const loadListAndClip = async (targetId?: string | null) => {
    const listRes = await apiGet("/api/clips");
    const list = listRes.clips || [];
    setClipList(list);
    const idToLoad = targetId || selectedClipId || list[0]?.id;
    if (idToLoad) {
      setSelectedClipId(idToLoad);
      const res = await apiGet(`/api/clips/${idToLoad}`);
      if (res.clip) {
        setClip(res.clip);
        setEvalTimes(res.eval_times || []);
        setEvalCurves(res.eval_curves || []);
        if (res.limits) setLimits(res.limits);
        setDirty(false);
      }
    }
  };

  useEffect(() => {
    loadListAndClip(selectedClipId);
  }, [selectedClipId]);

  // Sync playhead indicator during live playback
  useEffect(() => {
    if (hud.playback?.playing && hud.playback?.clip_id === clip?.id) {
      setScrubT(hud.playback.t_sec);
    }
  }, [hud.playback?.t_sec, hud.playback?.playing, clip?.id]);

  // Render Blender-style F-curve canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !clip) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    const plotW = W - PAD_L - PAD_R;
    const plotH = H - PAD_T - PAD_B;
    const dur = Math.max(0.5, clip.duration || 1.0);

    const tToX = (t: number) => PAD_L + (t / dur) * plotW;
    const qToY = (q: number) => PAD_T + ((Y_MAX - q) / (Y_MAX - Y_MIN)) * plotH;

    // Background
    ctx.fillStyle = "#090f1d";
    ctx.fillRect(0, 0, W, H);

    // Joint-Limit Danger Zones for active joint
    const [lo, hi] = limits[activeJoint] || [-1.2, 1.2];
    ctx.fillStyle = "rgba(239, 68, 68, 0.14)";
    ctx.fillRect(PAD_L, PAD_T, plotW, Math.max(0, qToY(hi) - PAD_T));
    ctx.fillRect(PAD_L, qToY(lo), plotW, Math.max(0, PAD_T + plotH - qToY(lo)));

    // Grid lines
    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1;
    ctx.font = "10px monospace";
    ctx.fillStyle = "#64748b";
    for (let deg = -60; deg <= 60; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      const y = qToY(rad);
      ctx.beginPath();
      ctx.moveTo(PAD_L, y);
      ctx.lineTo(PAD_L + plotW, y);
      ctx.stroke();
      ctx.fillText(`${deg}°`, 4, y + 3);
    }
    const ticks = 6;
    for (let i = 0; i <= ticks; i++) {
      const t = (dur * i) / ticks;
      const x = tToX(t);
      ctx.beginPath();
      ctx.moveTo(x, PAD_T);
      ctx.lineTo(x, PAD_T + plotH);
      ctx.stroke();
      ctx.fillText(`${t.toFixed(1)}s`, x - 12, H - 6);
    }

    // Zero axis highlight
    ctx.strokeStyle = "#334155";
    ctx.beginPath();
    ctx.moveTo(PAD_L, qToY(0));
    ctx.lineTo(PAD_L + plotW, qToY(0));
    ctx.stroke();

    // Draw smooth evaluated curves (or direct keyframe segments if unsaved drag)
    for (let j = 0; j < 12; j++) {
      if (!visibleJoints[j]) continue;
      ctx.strokeStyle = JOINT_META[j].color;
      ctx.lineWidth = j === activeJoint ? 2.4 : 1.3;
      ctx.beginPath();
      if (!dirty && evalTimes.length > 1) {
        evalTimes.forEach((t, idx) => {
          const x = tToX(t);
          const y = qToY(evalCurves[idx][j]);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
      } else {
        clip.keyframes.forEach((kf, idx) => {
          const x = tToX(kf.t);
          const y = qToY(kf.q[j]);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
      }
      ctx.stroke();

      // Draw draggable keyframe diamond handles (skip clutter if dense > 60 pts)
      if (clip.keyframes.length <= 60) {
        clip.keyframes.forEach((kf) => {
          const x = tToX(kf.t);
          const y = qToY(kf.q[j]);
          ctx.fillStyle = j === activeJoint ? "#ffffff" : JOINT_META[j].color;
          ctx.beginPath();
          ctx.arc(x, y, j === activeJoint ? 4.5 : 3, 0, Math.PI * 2);
          ctx.fill();
        });
      }
    }

    // Scrub Playhead Line
    const px = tToX(Math.max(0, Math.min(dur, scrubT)));
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(px, PAD_T - 8);
    ctx.lineTo(px, PAD_T + plotH);
    ctx.stroke();
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(px - 4, PAD_T - 10, 8, 8);
  }, [clip, evalTimes, evalCurves, visibleJoints, activeJoint, scrubT, limits, dirty]);

  const getCanvasCoords = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    return { x, y, W: canvas.width, H: canvas.height };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!clip) return;
    const { x, y, W, H } = getCanvasCoords(e);
    const plotW = W - PAD_L - PAD_R;
    const plotH = H - PAD_T - PAD_B;
    const dur = Math.max(0.5, clip.duration || 1.0);
    const tToX = (t: number) => PAD_L + (t / dur) * plotW;
    const qToY = (q: number) => PAD_T + ((Y_MAX - q) / (Y_MAX - Y_MIN)) * plotH;

    // Top ruler click -> playhead scrub
    if (y < PAD_T + 8) {
      const t = Math.max(0, Math.min(dur, ((x - PAD_L) / plotW) * dur));
      dragRef.current = { kind: "playhead", kfIdx: -1, jointIdx: -1 };
      setScrubT(t);
      apiPost("/api/playback/control", { action: "seek", clip_id: clip.id, t_sec: t });
      return;
    }

    // Hit-test visible keyframes
    if (clip.keyframes.length <= 60) {
      let bestDist = 11;
      let hitKf = -1;
      let hitJoint = -1;
      for (let j = 0; j < 12; j++) {
        if (!visibleJoints[j]) continue;
        clip.keyframes.forEach((kf, kfIdx) => {
          const d = Math.hypot(tToX(kf.t) - x, qToY(kf.q[j]) - y);
          if (d < bestDist) {
            bestDist = d;
            hitKf = kfIdx;
            hitJoint = j;
          }
        });
      }
      if (hitKf !== -1) {
        setActiveJoint(hitJoint);
        dragRef.current = { kind: "kf", kfIdx: hitKf, jointIdx: hitJoint };
        return;
      }
    }

    // Otherwise scrub playhead
    const t = Math.max(0, Math.min(dur, ((x - PAD_L) / plotW) * dur));
    dragRef.current = { kind: "playhead", kfIdx: -1, jointIdx: -1 };
    setScrubT(t);
    apiPost("/api/playback/control", { action: "seek", clip_id: clip.id, t_sec: t });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!clip || dragRef.current.kind === "none") return;
    const { x, y, W, H } = getCanvasCoords(e);
    const plotW = W - PAD_L - PAD_R;
    const plotH = H - PAD_T - PAD_B;
    const dur = Math.max(0.5, clip.duration || 1.0);

    if (dragRef.current.kind === "playhead") {
      const t = Math.max(0, Math.min(dur, ((x - PAD_L) / plotW) * dur));
      setScrubT(t);
      apiPost("/api/playback/control", { action: "seek", clip_id: clip.id, t_sec: t });
      return;
    }

    if (dragRef.current.kind === "kf") {
      const { kfIdx, jointIdx } = dragRef.current;
      const newQ = Math.max(Y_MIN, Math.min(Y_MAX, Y_MAX - ((y - PAD_T) / plotH) * (Y_MAX - Y_MIN)));
      const newT = Math.max(0, Math.min(dur, ((x - PAD_L) / plotW) * dur));
      const nextKfs = clip.keyframes.map((kf, i) => {
        if (i !== kfIdx) return kf;
        const qCopy = [...kf.q];
        qCopy[jointIdx] = Number(newQ.toFixed(4));
        return { t: i === 0 ? 0 : Number(newT.toFixed(3)), q: qCopy };
      });
      setClip({ ...clip, keyframes: nextKfs });
      setDirty(true);
      // Live preview edited pose on 3D robot immediately
      apiPost("/api/joints", { angles_rad: nextKfs[kfIdx].q });
    }
  };

  const handleMouseUp = () => {
    dragRef.current = { kind: "none", kfIdx: -1, jointIdx: -1 };
  };

  const saveEdits = async () => {
    if (!clip) return;
    const res = await apiPost("/api/clips/save", clip);
    if (res.clip) {
      setClip(res.clip);
      setEvalTimes(res.eval_times || []);
      setEvalCurves(res.eval_curves || []);
      setDirty(false);
    }
  };

  const runOp = async (op: string, params: Record<string, unknown> = {}) => {
    if (!clip) return;
    if (dirty) await saveEdits();
    const res = await apiPost("/api/editor/process", { clip_id: clip.id, op, params });
    if (res.clip) {
      setClip(res.clip);
      setEvalTimes(res.eval_times || []);
      setEvalCurves(res.eval_curves || []);
      setDirty(false);
    }
  };

  const isolateLeg = (leg: string) => {
    setVisibleJoints(JOINT_META.map((m) => (leg === "ALL" ? true : m.leg === leg)));
    const firstIdx = JOINT_META.findIndex((m) => leg === "ALL" || m.leg === leg);
    if (firstIdx >= 0) setActiveJoint(firstIdx);
  };

  const isPlaying = hud.playback?.playing && hud.playback?.clip_id === clip?.id;

  return (
    <div className="space-y-2.5 text-xs">
      {/* Clip Selector & Playback Bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          value={clip?.id || ""}
          onChange={(e) => setSelectedClipId(e.target.value)}
          className="px-2 py-1 bg-slate-950 border border-slate-700 rounded text-xs max-w-[165px]"
        >
          {clipList.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>

        <button
          onClick={() => clip && apiPost("/api/playback/control", { action: isPlaying ? "pause" : "play", clip_id: clip.id })}
          className="px-2.5 py-1 rounded bg-emerald-600/25 border border-emerald-500 text-emerald-300 flex items-center gap-1"
        >
          {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          {isPlaying ? "Pause" : "Play"}
        </button>

        <button
          onClick={() => apiPost("/api/playback/control", { action: "stop" })}
          className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-300"
        >
          <Square className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={saveEdits}
          className={`ml-auto px-2.5 py-1 rounded font-semibold flex items-center gap-1 ${
            dirty ? "bg-amber-500 text-slate-950 animate-pulse" : "bg-sky-600/25 border border-sky-500 text-sky-300"
          }`}
        >
          <Save className="w-3.5 h-3.5" /> {dirty ? "Save Changes*" : "Saved"}
        </button>
      </div>

      {/* Leg Filter & Joint Channel Toggles */}
      <div className="flex flex-wrap items-center gap-1">
        {["FL", "BL", "BR", "FR", "ALL"].map((leg) => (
          <button
            key={leg}
            onClick={() => isolateLeg(leg)}
            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 font-mono text-[10px]"
          >
            {leg}
          </button>
        ))}
        <span className="ml-auto text-[10px] font-mono text-slate-400">
          Active: <strong className="text-amber-300">{JOINT_META[activeJoint].name}</strong> · t={scrubT.toFixed(2)}s
        </span>
      </div>

      <div className="flex flex-wrap gap-1">
        {JOINT_META.map((m, i) => (
          <button
            key={m.name}
            onClick={() => {
              const next = [...visibleJoints];
              next[i] = !next[i];
              setVisibleJoints(next);
              if (next[i]) setActiveJoint(i);
            }}
            style={{ borderColor: visibleJoints[i] ? m.color : "#334155" }}
            className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${
              visibleJoints[i] ? "bg-slate-800 text-slate-100" : "bg-slate-950 text-slate-500"
            }`}
          >
            {m.name}
          </button>
        ))}
      </div>

      {/* Interactive F-Curve Canvas */}
      <div className="rounded border border-slate-800 overflow-hidden bg-slate-950">
        <canvas
          ref={canvasRef}
          width={560}
          height={235}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          className="w-full h-[235px] cursor-crosshair block"
        />
        <div className="px-2 py-1 bg-slate-900/90 text-[10px] text-slate-400 flex justify-between font-mono">
          <span>Drag dots to edit keyframes · Click top bar to scrub live 3D twin</span>
          <span>{clip?.keyframes.length || 0} keyframes · Red = Limit Zone</span>
        </div>
      </div>

      {/* Blender-Style Cleanup Operations */}
      <div className="grid grid-cols-3 gap-1.5">
        <button onClick={() => runOp("smooth", { window: 9, polyorder: 3 })} className="py-1.5 px-2 rounded bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/70 text-indigo-200 flex items-center justify-center gap-1">
          <Sparkles className="w-3.5 h-3.5" /> Smooth (SG)
        </button>
        <button onClick={() => runOp("clamp")} className="py-1.5 px-2 rounded bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/70 text-rose-200 flex items-center justify-center gap-1">
          <ShieldAlert className="w-3.5 h-3.5" /> Clamp Limits
        </button>
        <button onClick={() => runOp("mirror")} className="py-1.5 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 flex items-center justify-center gap-1">
          <FlipHorizontal2 className="w-3.5 h-3.5" /> Mirror L↔R
        </button>
        <button onClick={() => runOp("loop_blend", { blend_sec: 0.35 })} className="py-1.5 px-2 rounded bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/70 text-emerald-200 flex items-center justify-center gap-1">
          <Repeat className="w-3.5 h-3.5" /> Loop Blend
        </button>
        <button onClick={() => runOp("simplify", { keyframes: 10 })} className="py-1.5 px-2 rounded bg-amber-600/20 hover:bg-amber-600/35 border border-amber-500/70 text-amber-200 flex items-center justify-center gap-1">
          <Scissors className="w-3.5 h-3.5" /> Simplify (10 KF)
        </button>
        <div className="grid grid-cols-2 gap-1">
          <button onClick={() => runOp("time_scale", { scale: 0.8 })} className="py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 font-mono text-[10px] flex items-center justify-center gap-0.5">
            <Gauge className="w-3 h-3" /> 0.8×
          </button>
          <button onClick={() => runOp("time_scale", { scale: 1.25 })} className="py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 font-mono text-[10px] flex items-center justify-center gap-0.5">
            1.25×
          </button>
        </div>
      </div>
    </div>
  );
};
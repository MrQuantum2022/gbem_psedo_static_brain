import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Circle,
  Play,
  SlidersHorizontal,
  Square,
  Trash2,
  Save,
  ShieldCheck,
} from "lucide-react";
import { apiDelete, apiGet, apiPost } from "../../services/wsClient";
import { useStudioStore } from "../../store/useStudioStore";

interface ClipMeta {
  id: string;
  name: string;
  category: string;
  type: string;
  duration: number;
  loop: boolean;
  keyframe_count: number;
}

export const RecorderPanel: React.FC = () => {
  const { hud, openClipInEditor } = useStudioStore();
  const [clips, setClips] = useState<ClipMeta[]>([]);
  const [recMode, setRecMode] = useState<"keyframe" | "continuous">("keyframe");
  const [source, setSource] = useState<"q_act" | "q_cmd">("q_act");
  const [kfStep, setKfStep] = useState(0.5);
  const [activeRec, setActiveRec] = useState<string | null>(null);
  const [draftKfs, setDraftKfs] = useState<Array<{ t: number; q: number[] }>>([]);
  const [clipName, setClipName] = useState("hifi_custom");
  const [category, setCategory] = useState("idle");
  const [loopClip, setLoopClip] = useState(false);

  const refresh = async () => {
    const res = await apiGet("/api/clips");
    setClips(res.clips || []);
    if (res.recorder) {
      setActiveRec(res.recorder.recording_mode);
      setDraftKfs(res.recorder.draft_keyframes || []);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  // Spacebar quick-snapshot shortcut during active keyframe recording
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeRec === "keyframe" && e.code === "Space" && document.activeElement?.tagName !== "INPUT") {
        e.preventDefault();
        snapKeyframe();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeRec]);

  const disableServosForPuppet = async () => {
    await apiPost("/api/safety", { servo_enable: false });
  };

  const startRec = async () => {
    const res = await apiPost("/api/recorder/start", {
      mode: recMode,
      source,
      kf_step_sec: kfStep,
    });
    setActiveRec(res.recording_mode);
    setDraftKfs(res.draft_keyframes || []);
  };

  const snapKeyframe = async () => {
    const res = await apiPost("/api/recorder/keyframe", {});
    setDraftKfs(res.draft_keyframes || []);
  };

  const removeDraftKf = async (idx: number) => {
    const res = await apiDelete(`/api/recorder/keyframe/${idx}`);
    setDraftKfs(res.draft_keyframes || []);
  };

  const stopAndSave = async (discard = false) => {
    await apiPost("/api/recorder/stop", {
      name: clipName,
      category,
      loop: loopClip,
      discard,
    });
    setActiveRec(null);
    setDraftKfs([]);
    await refresh();
  };

  const playClip = async (id: string) => {
    const isThisPlaying = hud.playback?.playing && hud.playback?.clip_id === id;
    await apiPost("/api/playback/control", {
      action: isThisPlaying ? "stop" : "play",
      clip_id: id,
    });
  };

  const deleteClip = async (id: string) => {
    await apiDelete(`/api/clips/${id}`);
    await refresh();
  };

  return (
    <div className="space-y-3 text-xs">
      {/* Hardware Safety Interlock Banner */}
      {source === "q_act" && hud.servo_enable ? (
        <div className="p-2.5 rounded bg-amber-950/60 border border-amber-500/80 flex items-center justify-between gap-2">
          <div className="flex items-start gap-2 text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <div>
              <div className="font-semibold">Servos Powered — Switch Servo Rail OFF Before Hand Puppeting</div>
              <div className="text-[11px] text-amber-300/80">
                Keep Pico on USB so AS5600 encoders stream while motors are free.
              </div>
            </div>
          </div>
          <button
            onClick={disableServosForPuppet}
            className="px-2.5 py-1.5 rounded bg-amber-500 text-slate-950 font-bold shrink-0"
          >
            Free Servos
          </button>
        </div>
      ) : (
        <div className="p-2 rounded bg-emerald-950/40 border border-emerald-700/60 flex items-center gap-2 text-emerald-300">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>
            {source === "q_cmd"
              ? "Home Pose Capture Mode (recording commanded targets q_cmd)."
              : "Servos Free — safe for slow manual AS5600 kinesthetic recording."}
          </span>
        </div>
      )}

      {/* Recorder Configuration & Controls */}
      <div className="p-2.5 rounded bg-slate-950/70 border border-slate-800 space-y-2.5">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-[10px] text-slate-400 block mb-1">Recording Mode</label>
            <div className="grid grid-cols-2 gap-1">
              <button
                disabled={!!activeRec}
                onClick={() => setRecMode("keyframe")}
                className={`py-1 rounded border ${recMode === "keyframe" ? "bg-sky-600 border-sky-400 text-white" : "bg-slate-800 border-slate-700 text-slate-300"}`}
              >
                Keyframe Spline
              </button>
              <button
                disabled={!!activeRec}
                onClick={() => setRecMode("continuous")}
                className={`py-1 rounded border ${recMode === "continuous" ? "bg-sky-600 border-sky-400 text-white" : "bg-slate-800 border-slate-700 text-slate-300"}`}
              >
                50 Hz Live
              </button>
            </div>
          </div>

          <div>
            <label className="text-[10px] text-slate-400 block mb-1">Capture Source</label>
            <div className="grid grid-cols-2 gap-1">
              <button
                disabled={!!activeRec}
                onClick={() => setSource("q_act")}
                className={`py-1 rounded border ${source === "q_act" ? "bg-amber-500 text-slate-950 font-semibold border-amber-400" : "bg-slate-800 border-slate-700 text-slate-300"}`}
              >
                AS5600 (Lab)
              </button>
              <button
                disabled={!!activeRec}
                onClick={() => setSource("q_cmd")}
                className={`py-1 rounded border ${source === "q_cmd" ? "bg-amber-500 text-slate-950 font-semibold border-amber-400" : "bg-slate-800 border-slate-700 text-slate-300"}`}
              >
                Target (Home)
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <input
            value={clipName}
            onChange={(e) => setClipName(e.target.value)}
            placeholder="Clip name (e.g. hifi)"
            className="col-span-1 px-2 py-1 bg-slate-900 border border-slate-700 rounded"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="px-2 py-1 bg-slate-900 border border-slate-700 rounded"
          >
            <option value="idle">Idle / Expressive</option>
            <option value="look">Look Around</option>
            <option value="tilt">Front Body Tilt</option>
            <option value="walk">Walk / Turn</option>
            <option value="custom">Custom</option>
          </select>
          <label className="flex items-center justify-between px-2 py-1 bg-slate-900 border border-slate-700 rounded">
            <span className="text-slate-400">Step(s)</span>
            <input
              type="number"
              min={0.1}
              max={2.0}
              step={0.1}
              value={kfStep}
              onChange={(e) => setKfStep(parseFloat(e.target.value) || 0.5)}
              className="w-12 bg-transparent text-right font-mono"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!activeRec ? (
            <button
              onClick={startRec}
              className="px-3 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold flex items-center gap-1.5"
            >
              <Circle className="w-3.5 h-3.5 fill-current" /> Start {recMode === "keyframe" ? "Keyframe Session" : "50 Hz Capture"}
            </button>
          ) : (
            <>
              {activeRec === "keyframe" && (
                <button
                  onClick={snapKeyframe}
                  className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold flex items-center gap-1.5"
                >
                  <Camera className="w-3.5 h-3.5" /> Snap Keyframe (Space)
                </button>
              )}
              <button
                onClick={() => stopAndSave(false)}
                className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" /> Save Clip ({draftKfs.length})
              </button>
              <button
                onClick={() => stopAndSave(true)}
                className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300"
              >
                Discard
              </button>
            </>
          )}

          <label className="ml-auto flex items-center gap-1.5 text-slate-300">
            <input type="checkbox" checked={loopClip} onChange={(e) => setLoopClip(e.target.checked)} />
            Loopable
          </label>
        </div>

        {activeRec === "keyframe" && draftKfs.length > 0 && (
          <div className="max-h-24 overflow-y-auto border-t border-slate-800 pt-1.5 space-y-1 font-mono text-[10px]">
            {draftKfs.map((kf, i) => (
              <div key={i} className="flex items-center justify-between px-2 py-0.5 bg-slate-900 rounded">
                <span>KF #{i + 1} @ {kf.t.toFixed(2)}s — FL[{(kf.q[0]*57.3).toFixed(0)}°, {(kf.q[1]*57.3).toFixed(0)}°, {(kf.q[2]*57.3).toFixed(0)}°]</span>
                <button onClick={() => removeDraftKf(i)} className="text-rose-400 hover:text-rose-300">✕</button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Saved Clip Library */}
      <div className="space-y-1.5">
        <div className="font-semibold text-slate-300 flex items-center justify-between">
          <span>Saved Animation Library ({clips.length} clips)</span>
          <span className="text-[10px] font-mono text-slate-500">backend/storage/clips/*.json</span>
        </div>

        <div className="space-y-1.5 max-h-[34vh] overflow-y-auto pr-1">
          {clips.map((c) => {
            const isPlaying = hud.playback?.playing && hud.playback?.clip_id === c.id;
            return (
              <div
                key={c.id}
                className="p-2 rounded bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-2"
              >
                <div>
                  <div className="font-semibold text-slate-100">{c.name}</div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {c.category} · {c.type} · {c.duration.toFixed(2)}s · {c.keyframe_count} pts {c.loop ? "· LOOP" : ""}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => playClip(c.id)}
                    className={`px-2 py-1 rounded flex items-center gap-1 ${
                      isPlaying ? "bg-rose-600 text-white" : "bg-emerald-600/25 border border-emerald-500/60 text-emerald-300"
                    }`}
                  >
                    {isPlaying ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    {isPlaying ? "Stop" : "Play"}
                  </button>
                  <button
                    onClick={() => openClipInEditor(c.id)}
                    className="px-2 py-1 rounded bg-indigo-600/25 border border-indigo-500/60 text-indigo-300 flex items-center gap-1"
                  >
                    <SlidersHorizontal className="w-3 h-3" /> Edit Curve
                  </button>
                  <button
                    onClick={() => deleteClip(c.id)}
                    className="p-1 rounded bg-slate-800 hover:bg-rose-900/60 text-slate-400 hover:text-rose-300"
                    title="Delete clip"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
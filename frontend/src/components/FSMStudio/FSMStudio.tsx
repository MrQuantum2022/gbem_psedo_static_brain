import React, { useCallback, useEffect, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  addEdge,
  useNodesState,
  useEdgesState,
  Handle,
  Position,
  Connection,
  Edge,
  Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Play, Square, Plus, Save, Trash2, Zap, Activity } from "lucide-react";
import { apiGet, apiPost } from "../../services/wsClient";
import { useStudioStore } from "../../store/useStudioStore";

const PRESET_OPTIONS = [
  { id: "look_around", label: "Look Around (Scan / Dir)" },
  { id: "front_tilt", label: "Front Body Tilt (--/--)" },
  { id: "agility_orbit", label: "Agility Body Revolve" },
  { id: "walk_dir", label: "Walk Direction" },
  { id: "turn_around", label: "Turn Around (22.5°–360°)" },
];

const StateNode: React.FC<{ data: any; selected: boolean }> = ({ data, selected }) => {
  const isActive = Boolean(data._isActive);
  return (
    <div
      className={`px-3 py-2 rounded-md border text-[11px] min-w-[140px] shadow-md transition ${
        isActive
          ? "bg-emerald-950/90 border-emerald-400 ring-2 ring-emerald-400/50 text-emerald-100"
          : selected
          ? "bg-slate-800 border-amber-400 text-slate-100"
          : "bg-slate-900 border-slate-700 text-slate-200"
      }`}
    >
      <Handle type="target" position={Position.Left} className="!bg-sky-400 !w-2.5 !h-2.5" />
      <div className="flex items-center justify-between gap-2 font-semibold">
        <span>{data.label}</span>
        {isActive && <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />}
      </div>
      <div className="text-[10px] font-mono text-slate-400 mt-0.5">
        {data.action_type === "clip" ? `CLIP: ${data.clip_id || "none"}` : `PROC: ${data.preset || "none"}`}
      </div>
      {isActive && (
        <div className="text-[10px] font-mono text-emerald-300 mt-0.5">
          t = {Number(data._elapsed || 0).toFixed(1)}s
        </div>
      )}
      <Handle type="source" position={Position.Right} className="!bg-amber-400 !w-2.5 !h-2.5" />
    </div>
  );
};

const nodeTypes = { stateNode: StateNode };

export const FSMStudio: React.FC = () => {
  const { hud } = useStudioStore();
  const [fsmId, setFsmId] = useState("demo_viva_fsm");
  const [fsmName, setFsmName] = useState("Quadragon Demo FSM");
  const [initialState, setInitialState] = useState("idle_scan");
  const [clips, setClips] = useState<Array<{ id: string; name: string }>>([]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);

  const fsmLive = hud.fsm;

  const formatEdgeLabel = (d: any) => {
    const trig = d?.trigger || "hotkey";
    const keyTag = d?.hotkey ? `[${d.hotkey}] ` : "";
    if (trig === "tof_near") return `${keyTag}ToF≤${d.threshold}m (${d.blend_sec}s)`;
    if (trig === "tof_far") return `${keyTag}ToF≥${d.threshold}m (${d.blend_sec}s)`;
    if (trig === "imu_tilt") return `${keyTag}Tilt≥${d.threshold}° (${d.blend_sec}s)`;
    if (trig === "timeout") return `${keyTag}${d.threshold}s (${d.blend_sec}s)`;
    if (trig === "on_complete") return `${keyTag}Done (${d.blend_sec}s)`;
    return `${keyTag}Key (${d.blend_sec}s)`;
  };

  const loadData = async () => {
    const [clipRes, fsmRes] = await Promise.all([apiGet("/api/clips"), apiGet(`/api/fsm/${fsmId}`)]);
    setClips(clipRes.clips || []);
    if (fsmRes.graph) {
      const g = fsmRes.graph;
      setFsmName(g.name || g.id);
      setInitialState(g.initial_state || g.nodes?.[0]?.id || "");
      setNodes(
        (g.nodes || []).map((n: any) => ({
          id: n.id,
          type: "stateNode",
          position: n.position || { x: 80, y: 80 },
          data: n.data || { label: n.id, action_type: "procedural", preset: "look_around", params: {} },
        }))
      );
      setEdges(
        (g.edges || []).map((e: any) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          data: e.data || { trigger: "hotkey", threshold: 0, hotkey: "1", blend_sec: 0.35 },
          label: formatEdgeLabel(e.data),
          style: { stroke: "#64748b", strokeWidth: 1.8 },
          labelStyle: { fill: "#cbd5e1", fontSize: 10, fontFamily: "monospace" },
          labelBgStyle: { fill: "#0f172a", fillOpacity: 0.9 },
        }))
      );
    }
  };

  useEffect(() => {
    loadData();
  }, [fsmId]);

  // Reflect live active state & blending edge directly onto React Flow nodes/edges
  useEffect(() => {
    setNodes((nds) =>
      nds.map((n) => ({
        ...n,
        data: {
          ...n.data,
          _isActive: Boolean(fsmLive?.running && fsmLive?.active_state === n.id),
          _elapsed: fsmLive?.state_elapsed || 0,
        },
      }))
    );
    setEdges((eds) =>
      eds.map((e) => {
        const isActiveEdge = Boolean(fsmLive?.running && fsmLive?.blending && fsmLive?.active_edge_id === e.id);
        return {
          ...e,
          animated: isActiveEdge,
          style: {
            stroke: isActiveEdge ? "#34d399" : "#64748b",
            strokeWidth: isActiveEdge ? 3 : 1.8,
          },
        };
      })
    );
  }, [fsmLive?.running, fsmLive?.active_state, fsmLive?.blending, fsmLive?.active_edge_id, fsmLive?.state_elapsed]);

  // Global number-key hotkeys when FSM is running
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!fsmLive?.running) return;
      if (["INPUT", "SELECT", "TEXTAREA"].includes((document.activeElement as HTMLElement)?.tagName)) return;
      if (/^[a-z0-9]$/i.test(e.key)) {
        apiPost("/api/fsm/control", { action: "hotkey", key: e.key });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fsmLive?.running]);

  const onConnect = useCallback(
    (conn: Connection) => {
      const data = { trigger: "hotkey", threshold: 0.35, hotkey: "1", blend_sec: 0.35 };
      setEdges((eds) =>
        addEdge(
          {
            ...conn,
            id: `e_${conn.source}_${conn.target}_${Date.now().toString().slice(-3)}`,
            data,
            label: formatEdgeLabel(data),
            style: { stroke: "#64748b", strokeWidth: 1.8 },
            labelStyle: { fill: "#cbd5e1", fontSize: 10, fontFamily: "monospace" },
            labelBgStyle: { fill: "#0f172a", fillOpacity: 0.9 },
          },
          eds
        )
      );
    },
    [setEdges]
  );

  const addStateNode = () => {
    const id = `state_${nodes.length + 1}`;
    const newNode: Node = {
      id,
      type: "stateNode",
      position: { x: 120 + (nodes.length % 3) * 180, y: 60 + nodes.length * 40 },
      data: {
        label: `State ${nodes.length + 1}`,
        action_type: "clip",
        clip_id: clips[0]?.id || "",
        preset: "look_around",
        params: {},
      },
    };
    setNodes((nds) => [...nds, newNode]);
    setSelectedNodeId(id);
    setSelectedEdgeId(null);
  };

  const saveGraph = async () => {
    const cleanNodes = nodes.map((n) => {
      const { _isActive, _elapsed, ...cleanData } = (n.data || {}) as any;
      return { id: n.id, position: n.position, data: cleanData };
    });
    const cleanEdges = edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      data: e.data || {},
    }));
    await apiPost("/api/fsm/save", {
      id: fsmId,
      name: fsmName,
      initial_state: initialState || cleanNodes[0]?.id || "",
      nodes: cleanNodes,
      edges: cleanEdges,
    });
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1500);
  };

  const toggleRun = async () => {
    if (fsmLive?.running) {
      await apiPost("/api/fsm/control", { action: "stop" });
    } else {
      await saveGraph();
      await apiPost("/api/fsm/control", { action: "start", fsm_id: fsmId });
    }
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId);
  const selectedEdge = edges.find((e) => e.id === selectedEdgeId);

  const patchSelectedNode = (patch: Record<string, unknown>) => {
    if (!selectedNodeId) return;
    setNodes((nds) =>
      nds.map((n) => (n.id === selectedNodeId ? { ...n, data: { ...n.data, ...patch } } : n))
    );
  };

  const patchSelectedEdge = (patch: Record<string, unknown>) => {
    if (!selectedEdgeId) return;
    setEdges((eds) =>
      eds.map((e) => {
        if (e.id !== selectedEdgeId) return e;
        const nextData = { ...(e.data || {}), ...patch };
        return { ...e, data: nextData, label: formatEdgeLabel(nextData) };
      })
    );
  };

  return (
    <div className="space-y-2.5 text-xs">
      {/* Top Control & Live Inspector Bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          onClick={toggleRun}
          className={`px-3 py-1.5 rounded font-semibold flex items-center gap-1 ${
            fsmLive?.running
              ? "bg-rose-600 hover:bg-rose-500 text-white"
              : "bg-emerald-600 hover:bg-emerald-500 text-white"
          }`}
        >
          {fsmLive?.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          {fsmLive?.running ? "Stop FSM" : "Run Live FSM"}
        </button>

        <button
          onClick={addStateNode}
          className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 flex items-center gap-1"
        >
          <Plus className="w-3.5 h-3.5 text-amber-400" /> Add State
        </button>

        <button
          onClick={saveGraph}
          className="px-2.5 py-1.5 rounded bg-sky-600/25 hover:bg-sky-600/40 border border-sky-500 text-sky-300 flex items-center gap-1"
        >
          <Save className="w-3.5 h-3.5" /> {savedToast ? "Saved!" : "Save Graph"}
        </button>

        <div className="ml-auto flex items-center gap-2 font-mono text-[10px] bg-slate-950 px-2 py-1 rounded border border-slate-800">
          <span>ToF Min: <strong className="text-emerald-300">{(fsmLive?.tof_min_m ?? 1.0).toFixed(2)}m</strong></span>
          <span>Tilt: <strong className="text-sky-300">{(fsmLive?.imu_tilt_deg ?? 0).toFixed(1)}°</strong></span>
        </div>
      </div>

      {/* Live Transition & Cosine Cross-Fade Inspector Strip */}
      <div className="p-2 rounded bg-slate-950 border border-slate-800 space-y-1">
        <div className="flex items-center justify-between font-mono text-[11px]">
          <span className="flex items-center gap-1.5">
            <Activity className={`w-3.5 h-3.5 ${fsmLive?.running ? "text-emerald-400" : "text-slate-500"}`} />
            STATE: <strong className="text-amber-300">{fsmLive?.running ? fsmLive.active_state : "STOPPED"}</strong>
          </span>
          <span className="text-slate-400 truncate max-w-[230px]">{fsmLive?.last_transition || "Idle"}</span>
        </div>
        {fsmLive?.blending && (
          <div className="w-full h-1.5 bg-slate-800 rounded overflow-hidden">
            <div className="h-full bg-emerald-400 transition-all" style={{ width: `${fsmLive.blend_pct}%` }} />
          </div>
        )}
      </div>

      {/* React Flow Node Graph Canvas */}
      <div className="h-[255px] w-full rounded border border-slate-800 overflow-hidden bg-slate-950">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_, node) => {
            setSelectedNodeId(node.id);
            setSelectedEdgeId(null);
          }}
          onEdgeClick={(_, edge) => {
            setSelectedEdgeId(edge.id);
            setSelectedNodeId(null);
          }}
          fitView
        >
          <Background color="#1e293b" gap={18} />
          <Controls className="!bg-slate-800 !border-slate-700" />
        </ReactFlow>
      </div>

      {/* Selected Node / Edge Property Inspector */}
      {selectedNode && (
        <div className="p-2.5 rounded bg-slate-950/80 border border-amber-500/50 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-amber-300">State Inspector: {selectedNode.id}</span>
            <div className="flex gap-1.5">
              {fsmLive?.running && (
                <button
                  onClick={() => apiPost("/api/fsm/control", { action: "jump", state_id: selectedNode.id })}
                  className="px-2 py-0.5 rounded bg-emerald-600/30 border border-emerald-500 text-emerald-300 flex items-center gap-1"
                >
                  <Zap className="w-3 h-3" /> Jump Now
                </button>
              )}
              <button
                onClick={() => setInitialState(selectedNode.id)}
                className={`px-2 py-0.5 rounded border text-[10px] ${
                  initialState === selectedNode.id ? "bg-sky-600 border-sky-400 text-white" : "bg-slate-800 border-slate-700"
                }`}
              >
                {initialState === selectedNode.id ? "Initial State" : "Set Initial"}
              </button>
              <button
                onClick={() => {
                  setNodes((nds) => nds.filter((n) => n.id !== selectedNode.id));
                  setEdges((eds) => eds.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id));
                  setSelectedNodeId(null);
                }}
                className="p-1 rounded bg-rose-900/50 text-rose-300"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <input
              value={String((selectedNode.data as any).label || "")}
              onChange={(e) => patchSelectedNode({ label: e.target.value })}
              placeholder="Label"
              className="px-2 py-1 bg-slate-900 border border-slate-700 rounded"
            />
            <select
              value={String((selectedNode.data as any).action_type || "procedural")}
              onChange={(e) => patchSelectedNode({ action_type: e.target.value })}
              className="px-2 py-1 bg-slate-900 border border-slate-700 rounded"
            >
              <option value="procedural">Procedural IK Motion</option>
              <option value="clip">Recorded Animation Clip</option>
            </select>
          </div>

          {(selectedNode.data as any).action_type === "clip" ? (
            <select
              value={String((selectedNode.data as any).clip_id || "")}
              onChange={(e) => patchSelectedNode({ clip_id: e.target.value })}
              className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded"
            >
              <option value="">-- Select Saved Clip --</option>
              {clips.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          ) : (
            <select
              value={String((selectedNode.data as any).preset || "look_around")}
              onChange={(e) => patchSelectedNode({ preset: e.target.value })}
              className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded"
            >
              {PRESET_OPTIONS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          )}
        </div>
      )}

      {selectedEdge && (
        <div className="p-2.5 rounded bg-slate-950/80 border border-sky-500/50 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-sky-300">
              Transition: {selectedEdge.source} → {selectedEdge.target}
            </span>
            <button
              onClick={() => {
                setEdges((eds) => eds.filter((e) => e.id !== selectedEdge.id));
                setSelectedEdgeId(null);
              }}
              className="p-1 rounded bg-rose-900/50 text-rose-300"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            <select
              value={String((selectedEdge.data as any)?.trigger || "hotkey")}
              onChange={(e) => patchSelectedEdge({ trigger: e.target.value })}
              className="col-span-2 px-2 py-1 bg-slate-900 border border-slate-700 rounded"
            >
              <option value="hotkey">Hotkey Trigger</option>
              <option value="tof_near">ToF Proximity ≤ (m)</option>
              <option value="tof_far">ToF Clear ≥ (m)</option>
              <option value="imu_tilt">IMU Tilt ≥ (°)</option>
              <option value="timeout">State Timeout (s)</option>
              <option value="on_complete">On Clip Complete</option>
            </select>
            <input
              type="number"
              step={0.05}
              value={Number((selectedEdge.data as any)?.threshold ?? 0.35)}
              onChange={(e) => patchSelectedEdge({ threshold: parseFloat(e.target.value) || 0 })}
              title="Trigger Threshold"
              className="px-2 py-1 bg-slate-900 border border-slate-700 rounded font-mono"
            />
            <input
              value={String((selectedEdge.data as any)?.hotkey || "")}
              onChange={(e) => patchSelectedEdge({ hotkey: e.target.value.slice(-1) })}
              placeholder="Key"
              title="Override Hotkey (e.g. 1-9)"
              className="px-2 py-1 bg-slate-900 border border-slate-700 rounded font-mono text-center"
            />
          </div>
          <label className="flex items-center gap-2 font-mono text-[10px]">
            <span>Cosine Cross-Fade: {Number((selectedEdge.data as any)?.blend_sec ?? 0.35).toFixed(2)}s</span>
            <input
              type="range"
              min={0.1}
              max={1.2}
              step={0.05}
              value={Number((selectedEdge.data as any)?.blend_sec ?? 0.35)}
              onChange={(e) => patchSelectedEdge({ blend_sec: parseFloat(e.target.value) })}
              className="flex-1 accent-emerald-400"
            />
          </label>
        </div>
      )}

      {/* Quick Demo-Day Hotkey Buttons */}
      {fsmLive?.running && (
        <div className="flex flex-wrap gap-1 pt-1">
          {["1", "2", "3", "4", "5"].map((k) => (
            <button
              key={k}
              onClick={() => apiPost("/api/fsm/control", { action: "hotkey", key: k })}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-amber-500 hover:text-slate-950 border border-slate-700 font-mono"
            >
              Fire Key [{k}]
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
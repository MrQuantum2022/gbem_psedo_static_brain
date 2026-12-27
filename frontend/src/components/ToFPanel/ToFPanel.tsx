import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Grid, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { Download, Layers, Trash2, Copy, Check, Compass } from "lucide-react";
import { apiGet, apiPost } from "../../services/wsClient";
import { telemetryRef, useStudioStore } from "../../store/useStudioStore";

const API_BASE = "http://localhost:8000";

const ToFCloudScene: React.FC<{ accumPoints: number[][]; pointSize: number }> = ({ accumPoints, pointSize }) => {
  const liveRef = useRef<THREE.Points>(null);
  const livePos = useMemo(() => new Float32Array(64 * 3), []);
  const liveCol = useMemo(() => new Float32Array(64 * 3), []);

  useFrame(() => {
    const tof = telemetryRef.current.tof;
    if (!liveRef.current || tof.length < 64) return;
    const fov = THREE.MathUtils.degToRad(45);
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const idx = r * 8 + c;
        const d = tof[idx] || 1.0;
        const yaw = ((c - 3.5) / 3.5) * (fov / 2);
        const pitch = ((3.5 - r) / 3.5) * (fov / 2);
        livePos[idx * 3 + 0] = d;
        livePos[idx * 3 + 1] = 0.14 + d * Math.tan(pitch);
        livePos[idx * 3 + 2] = d * Math.tan(yaw);

        const u = Math.max(0, Math.min(1, (d - 0.15) / 1.5));
        liveCol[idx * 3 + 0] = 1 - u;
        liveCol[idx * 3 + 1] = 0.85 * (1 - Math.abs(u - 0.5));
        liveCol[idx * 3 + 2] = u;
      }
    }
    liveRef.current.geometry.attributes.position.needsUpdate = true;
    liveRef.current.geometry.attributes.color.needsUpdate = true;
  });

  const accumGeo = useMemo(() => {
    const pos = new Float32Array(accumPoints.length * 3);
    accumPoints.forEach((p, i) => {
      pos[i * 3 + 0] = p[0];
      pos[i * 3 + 1] = p[2]; // Z-up backend -> Y-up Three.js
      pos[i * 3 + 2] = -p[1];
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    return g;
  }, [accumPoints]);

  return (
    <>
      <points ref={liveRef}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" count={64} array={livePos} itemSize={3} />
          <bufferAttribute attach="attributes-color" count={64} array={liveCol} itemSize={3} />
        </bufferGeometry>
        <pointsMaterial size={pointSize} vertexColors sizeAttenuation />
      </points>
      {accumPoints.length > 0 && (
        <points geometry={accumGeo}>
          <pointsMaterial size={pointSize * 0.65} color="#38bdf8" transparent opacity={0.55} sizeAttenuation />
        </points>
      )}
    </>
  );
};

export const ToFPanel: React.FC = () => {
  const { hud } = useStudioStore();
  const [status, setStatus] = useState<any>({ accumulating: false, imu_compensate: true, accum_count: 0, exports: [] });
  const [accumPoints, setAccumPoints] = useState<number[][]>([]);
  const [pointSize, setPointSize] = useState(0.032);
  const [scanLabel, setScanLabel] = useState("lab_obstacle");
  const [lastExport, setLastExport] = useState<any>(null);
  const [copiedXml, setCopiedXml] = useState(false);

  const pollStatus = async () => {
    const res = await apiGet("/api/tof/status");
    if (res.status) setStatus(res.status);
    if (res.points) setAccumPoints(res.points);
  };

  useEffect(() => {
    pollStatus();
    const id = setInterval(pollStatus, 800);
    return () => clearInterval(id);
  }, []);

  const toggleAccum = async () => {
    const res = await apiPost("/api/tof/config", { accumulating: !status.accumulating });
    setStatus(res);
  };

  const toggleImuComp = async () => {
    const res = await apiPost("/api/tof/config", { imu_compensate: !status.imu_compensate });
    setStatus(res);
  };

  const clearScan = async () => {
    const res = await apiPost("/api/tof/clear", {});
    setStatus(res);
    setAccumPoints([]);
  };

  const runExport = async (format: string) => {
    const res = await apiPost("/api/tof/export", { format, label: scanLabel });
    setLastExport(res);
    if (res.status) setStatus(res.status);
  };

  const copyXml = async () => {
    if (!lastExport?.mujoco_xml) return;
    await navigator.clipboard.writeText(lastExport.mujoco_xml);
    setCopiedXml(true);
    setTimeout(() => setCopiedXml(false), 1800);
  };

  const cellColor = (d: number) => {
    const u = Math.max(0, Math.min(1, (d - 0.2) / 1.3));
    const r = Math.round(230 * (1 - u));
    const g = Math.round(180 * u + 40);
    const b = Math.round(110 * u + 30);
    return `rgb(${r}, ${g}, ${b})`;
  };

  return (
    <div className="space-y-3 text-xs">
      {/* Scan Controls */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          onClick={toggleAccum}
          className={`px-2.5 py-1.5 rounded border font-semibold flex items-center gap-1 ${
            status.accumulating
              ? "bg-emerald-600/30 border-emerald-400 text-emerald-200 animate-pulse"
              : "bg-slate-800 border-slate-700 text-slate-200"
          }`}
        >
          <Layers className="w-3.5 h-3.5" /> {status.accumulating ? "Accumulating..." : "Accumulate Scan"} ({status.accum_count})
        </button>

        <button
          onClick={toggleImuComp}
          className={`px-2.5 py-1.5 rounded border flex items-center gap-1 ${
            status.imu_compensate ? "bg-sky-600/25 border-sky-500 text-sky-300" : "bg-slate-800 border-slate-700 text-slate-400"
          }`}
        >
          <Compass className="w-3.5 h-3.5" /> IMU Level: {status.imu_compensate ? "ON" : "OFF"}
        </button>

        <button
          onClick={clearScan}
          className="px-2 py-1.5 rounded bg-slate-800 hover:bg-rose-900/60 border border-slate-700 text-slate-300 flex items-center gap-1"
        >
          <Trash2 className="w-3.5 h-3.5" /> Clear
        </button>
      </div>

      {/* Standalone 3D ToF Point Cloud Viewport */}
      <div className="h-[190px] w-full rounded border border-slate-800 overflow-hidden bg-slate-950 relative">
        <div className="absolute top-2 left-2 z-10 text-[10px] font-mono bg-slate-950/80 px-2 py-0.5 rounded border border-slate-800">
          VL53L5CX 8×8 · Min: <strong className="text-rose-400">{status.min_m}m</strong> · Max: <strong className="text-emerald-400">{status.max_m}m</strong>
        </div>
        <Canvas camera={{ position: [-0.4, 0.7, 1.3], fov: 45 }}>
          <color attach="background" args={["#090f1d"]} />
          <ambientLight intensity={0.7} />
          <Grid args={[3, 3]} cellSize={0.1} sectionSize={0.5} cellColor="#1e293b" sectionColor="#334155" />
          {/* Sensor Origin Marker */}
          <mesh position={[0, 0.14, 0]}>
            <boxGeometry args={[0.06, 0.04, 0.06]} />
            <meshStandardMaterial color="#f59e0b" />
          </mesh>
          <ToFCloudScene accumPoints={accumPoints} pointSize={pointSize} />
          <OrbitControls makeDefault target={[0.7, 0.15, 0]} />
        </Canvas>
      </div>

      {/* Live 8x8 Heatmap Matrix */}
      <div className="grid grid-cols-12 gap-2 items-center">
        <div className="col-span-6 grid grid-cols-8 gap-0.5 bg-slate-950 p-1.5 rounded border border-slate-800">
          {(hud.tof || []).slice(0, 64).map((d, i) => (
            <div
              key={i}
              style={{ backgroundColor: cellColor(d) }}
              className="aspect-square rounded-[2px] flex items-center justify-center text-[8px] font-mono text-slate-950 font-bold"
              title={`Zone ${i}: ${d.toFixed(2)}m`}
            >
              {d.toFixed(1)}
            </div>
          ))}
        </div>

        <div className="col-span-6 space-y-2">
          <div>
            <label className="text-[10px] text-slate-400 block mb-0.5">Export Filename Prefix</label>
            <input
              value={scanLabel}
              onChange={(e) => setScanLabel(e.target.value)}
              className="w-full px-2 py-1 bg-slate-950 border border-slate-700 rounded font-mono text-xs"
            />
          </div>
          <label className="block text-[10px] font-mono text-slate-400">
            Point Size: {pointSize.toFixed(3)}
            <input type="range" min={0.015} max={0.06} step={0.003} value={pointSize} onChange={(e) => setPointSize(parseFloat(e.target.value))} className="w-full accent-emerald-400" />
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <button onClick={() => runExport("ply")} className="py-1.5 rounded bg-amber-600/25 hover:bg-amber-600/40 border border-amber-500 text-amber-200 font-semibold">
              .PLY (Blender)
            </button>
            <button onClick={() => runExport("obj")} className="py-1.5 rounded bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500 text-indigo-200 font-semibold">
              .OBJ (Blender)
            </button>
            <button onClick={() => runExport("csv")} className="py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700">
              .CSV XYZ
            </button>
            <button onClick={() => runExport("mujoco_hfield")} className="py-1.5 rounded bg-emerald-600/25 hover:bg-emerald-600/40 border border-emerald-500 text-emerald-200 font-semibold">
              MuJoCo hfield
            </button>
          </div>
        </div>
      </div>

      {/* Latest Export Download & MuJoCo XML Snippet */}
      {lastExport?.ok && (
        <div className="p-2 rounded bg-emerald-950/40 border border-emerald-700/60 space-y-1.5 font-mono text-[10px]">
          <div className="flex items-center justify-between">
            <span className="text-emerald-300">Saved {lastExport.filename} ({lastExport.point_count} pts)</span>
            <a
              href={`${API_BASE}${lastExport.download_url}`}
              download
              className="px-2 py-0.5 rounded bg-emerald-600 text-white flex items-center gap-1"
            >
              <Download className="w-3 h-3" /> Download
            </a>
          </div>
          {lastExport.mujoco_xml && (
            <div className="relative">
              <pre className="p-1.5 rounded bg-slate-950 text-slate-300 overflow-x-auto">{lastExport.mujoco_xml}</pre>
              <button onClick={copyXml} className="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 flex items-center gap-1">
                {copiedXml ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} {copiedXml ? "Copied" : "Copy XML"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Grid, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
// @ts-ignore - urdf-loader ships JS without full strict TS declarations
import URDFLoader from "urdf-loader";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { telemetryRef, useStudioStore } from "../../store/useStudioStore";

// Locked 0..11 biological order: FL (0-2), BL (3-5), BR (6-8), FR (9-11)
const LEG_PATTERNS: Array<{ leg: RegExp; parts: [RegExp, RegExp, RegExp] }> = [
  { leg: /(^|_)fl(_|$)|front[_-]?left/i,  parts: [/hip|coxa/i, /thigh|femur/i, /calf|tibia/i] },
  { leg: /(^|_)bl(_|$)|back[_-]?left|rear[_-]?left/i,   parts: [/hip|coxa/i, /thigh|femur/i, /calf|tibia/i] },
  { leg: /(^|_)br(_|$)|back[_-]?right|rear[_-]?right/i, parts: [/hip|coxa/i, /thigh|femur/i, /calf|tibia/i] },
  { leg: /(^|_)fr(_|$)|front[_-]?right/i, parts: [/hip|coxa/i, /thigh|femur/i, /calf|tibia/i] },
];

function mapUrdfJoints(urdfJointNames: string[]): (string | null)[] {
  const mapped: (string | null)[] = new Array(12).fill(null);
  const used = new Set<string>();

  // 1. Smart semantic match by leg + joint segment name
  LEG_PATTERNS.forEach((lp, legIdx) => {
    lp.parts.forEach((partRe, partIdx) => {
      const found = urdfJointNames.find(
        (name) => !used.has(name) && lp.leg.test(name) && partRe.test(name)
      );
      if (found) {
        mapped[legIdx * 3 + partIdx] = found;
        used.add(found);
      }
    });
  });

  // 2. Fallback: assign any remaining revolute/continuous joints in order
  const remaining = urdfJointNames.filter((n) => !used.has(n));
  for (let i = 0; i < 12; i++) {
    if (!mapped[i] && remaining.length > 0) {
      mapped[i] = remaining.shift() || null;
    }
  }
  return mapped;
}

interface UrdfRobotProps {
  source: "q_act" | "q_cmd";
  ghost?: boolean;
  onStatus?: (status: { loaded: boolean; jointCount: number; names: string[]; error?: string }) => void;
}

const QuadragonURDFModel: React.FC<UrdfRobotProps> = ({ source, ghost = false, onStatus }) => {
  const torsoRef = useRef<THREE.Group>(null);
  const [robotObj, setRobotObj] = useState<any>(null);
  const jointMapRef = useRef<(string | null)[]>(new Array(12).fill(null));

  useEffect(() => {
    let cancelled = false;
    const loader = new URDFLoader();

    loader.loadMeshCb = (...args: any[]) => {
      const path = String(args[0] || "");
      const manager = args.find((a) => a && typeof a.itemStart === "function") as
        | THREE.LoadingManager
        | undefined;
      const done = args.find((a) => typeof a === "function") as
        | ((mesh: THREE.Object3D | null, err?: Error) => void)
        | undefined;

      const container = new THREE.Group();
      const filename = path.split(/[/\\]/).pop() || "";
      const stlLoader = new STLLoader(manager);

      stlLoader.load(
        `/robot/${filename}`,
        (geometry) => {
          geometry.computeVertexNormals();
          const isBase = /base/i.test(filename);
          const isThigh = /thigh|femur/i.test(filename);
          const color = ghost
            ? "#22d3ee"
            : isBase
            ? "#334155"
            : isThigh
            ? "#f59e0b"
            : "#94a3b8";

          const mat = new THREE.MeshStandardMaterial({
            color,
            wireframe: ghost,
            transparent: ghost,
            opacity: ghost ? 0.28 : 1.0,
            roughness: 0.45,
            metalness: 0.15,
          });
          const mesh = new THREE.Mesh(geometry, mat);
          mesh.castShadow = !ghost;
          mesh.receiveShadow = !ghost;

          if (done) {
            done(mesh);
          } else {
            container.add(mesh);
          }
        },
        undefined,
        (err) => {
          console.error(`Failed to load STL /robot/${filename}:`, err);
          if (done) done(null, err as Error);
        }
      );

      return done ? undefined : container;
    };

    loader.load(
      "/robot/quadragon.urdf",
      (robot: any) => {
        if (cancelled) return;
        const movableJoints = Object.keys(robot.joints || {}).filter(
          (k) => robot.joints[k]?.jointType !== "fixed"
        );
        jointMapRef.current = mapUrdfJoints(movableJoints);

        if (!ghost) {
          console.log("[Quadragon URDF] Detected movable joints:", movableJoints);
          console.log("[Quadragon URDF] Mapped 0..11 order:", jointMapRef.current);
          onStatus?.({
            loaded: true,
            jointCount: movableJoints.length,
            names: movableJoints,
          });
        }
        setRobotObj(robot);
      },
      undefined,
      (err: unknown) => {
        if (cancelled) return;
        console.error("[Quadragon URDF] Load failed:", err);
        if (!ghost) {
          onStatus?.({ loaded: false, jointCount: 0, names: [], error: String(err) });
        }
      }
    );

    return () => {
      cancelled = true;
    };
  }, [ghost]);

  useFrame(() => {
    const t = telemetryRef.current;
    if (torsoRef.current) {
      torsoRef.current.rotation.x = t.imu.roll;
      torsoRef.current.rotation.z = -t.imu.pitch;
    }
    if (!robotObj) return;

    const q = t[source];
    const map = jointMapRef.current;
    for (let i = 0; i < 12; i++) {
      const jointName = map[i];
      if (jointName && robotObj.joints[jointName]) {
        robotObj.setJointValue(jointName, q[i]);
      }
    }
  });

  if (!robotObj) return null;

  return (
    <group ref={torsoRef} position={[0, 0.14, 0]}>
      {/* URDF is Z-up; rotate -90 deg around X to align with Three.js Y-up floor */}
      <group rotation={[-Math.PI / 2, 0, 0]}>
        <primitive object={robotObj} />
      </group>
    </group>
  );
};

// Sprawling Spider Fallback (only shown if quadragon.urdf fails to load)
const SpiderFallbackModel: React.FC<{ source: "q_act" | "q_cmd" }> = ({ source }) => {
  const torsoRef = useRef<THREE.Group>(null);
  const hipRefs = useRef<Array<THREE.Group | null>>([null, null, null, null]);
  const thighRefs = useRef<Array<THREE.Group | null>>([null, null, null, null]);
  const calfRefs = useRef<Array<THREE.Group | null>>([null, null, null, null]);

  // X-configuration spider corners (FL, BL, BR, FR)
  const corners = [
    { id: "FL", pos: [ 0.06, 0, -0.06] as [number, number, number], yaw:  Math.PI * 0.25 },
    { id: "BL", pos: [-0.06, 0, -0.06] as [number, number, number], yaw:  Math.PI * 0.75 },
    { id: "BR", pos: [-0.06, 0,  0.06] as [number, number, number], yaw: -Math.PI * 0.75 },
    { id: "FR", pos: [ 0.06, 0,  0.06] as [number, number, number], yaw: -Math.PI * 0.25 },
  ];

  useFrame(() => {
    const t = telemetryRef.current;
    if (torsoRef.current) {
      torsoRef.current.rotation.x = t.imu.roll;
      torsoRef.current.rotation.z = -t.imu.pitch;
    }
    const q = t[source];
    for (let i = 0; i < 4; i++) {
      if (hipRefs.current[i]) hipRefs.current[i]!.rotation.y = corners[i].yaw + q[i * 3];
      if (thighRefs.current[i]) thighRefs.current[i]!.rotation.z = q[i * 3 + 1] + 0.2;
      if (calfRefs.current[i]) calfRefs.current[i]!.rotation.z = q[i * 3 + 2] - 1.35;
    }
  });

  return (
    <group ref={torsoRef} position={[0, 0.12, 0]}>
      <mesh>
        <boxGeometry args={[0.14, 0.036, 0.14]} />
        <meshStandardMaterial color="#334155" />
      </mesh>
      {corners.map((c, i) => (
        <group key={c.id} position={c.pos} ref={(el) => (hipRefs.current[i] = el)}>
          <group position={[0.032, 0, 0]} ref={(el) => (thighRefs.current[i] = el)}>
            <mesh position={[0.0575, 0, 0]}>
              <boxGeometry args={[0.115, 0.02, 0.02]} />
              <meshStandardMaterial color="#f59e0b" />
            </mesh>
            <group position={[0.115, 0, 0]} ref={(el) => (calfRefs.current[i] = el)}>
              <mesh position={[0.0575, 0, 0]}>
                <boxGeometry args={[0.115, 0.015, 0.015]} />
                <meshStandardMaterial color="#94a3b8" />
              </mesh>
            </group>
          </group>
        </group>
      ))}
    </group>
  );
};

const LiveToFCloud: React.FC = () => {
  const pointsRef = useRef<THREE.Points>(null);
  const positions = useMemo(() => new Float32Array(64 * 3), []);

  useFrame(() => {
    const tof = telemetryRef.current.tof;
    if (!pointsRef.current || tof.length < 64) return;
    const fov = THREE.MathUtils.degToRad(45);
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const idx = r * 8 + c;
        const d = tof[idx] || 1.0;
        const yaw = ((c - 3.5) / 3.5) * (fov / 2);
        const pitch = ((3.5 - r) / 3.5) * (fov / 2);
        positions[idx * 3 + 0] = 0.13 + d;
        positions[idx * 3 + 1] = 0.14 + d * Math.tan(pitch);
        positions[idx * 3 + 2] = d * Math.tan(yaw);
      }
    }
    pointsRef.current.geometry.attributes.position.needsUpdate = true;
  });

  return (
    <points ref={pointsRef}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" count={64} array={positions} itemSize={3} />
      </bufferGeometry>
      <pointsMaterial size={0.022} color="#34d399" sizeAttenuation />
    </points>
  );
};

export const RobotViewport: React.FC = () => {
  const { showGhost, setShowGhost, showToFInViewport, setShowToFInViewport, hud } = useStudioStore();
  const [urdfStatus, setUrdfStatus] = useState<{
    loaded: boolean;
    jointCount: number;
    names: string[];
    error?: string;
  }>({ loaded: false, jointCount: 0, names: [] });

  return (
    <div className="relative h-full w-full bg-slate-900 rounded-lg border border-slate-800 overflow-hidden">
      {/* Top Overlay Controls */}
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-2 text-xs">
        <span className="px-2.5 py-1 rounded bg-slate-950/80 border border-slate-700 font-semibold text-amber-400">
          {urdfStatus.loaded
            ? `QUADRAGON URDF (${urdfStatus.jointCount} JOINTS)`
            : urdfStatus.error
            ? "SPIDER FALLBACK (URDF ERR)"
            : "LOADING URDF..."}
        </span>
        <button
          onClick={() => setShowGhost(!showGhost)}
          className={`px-2.5 py-1 rounded border transition ${
            showGhost ? "bg-cyan-500/20 border-cyan-400 text-cyan-300" : "bg-slate-950/70 border-slate-700 text-slate-400"
          }`}
        >
          Ghost Target: {showGhost ? "ON" : "OFF"}
        </button>
        <button
          onClick={() => setShowToFInViewport(!showToFInViewport)}
          className={`px-2.5 py-1 rounded border transition ${
            showToFInViewport ? "bg-emerald-500/20 border-emerald-400 text-emerald-300" : "bg-slate-950/70 border-slate-700 text-slate-400"
          }`}
        >
          8×8 ToF Overlay: {showToFInViewport ? "ON" : "OFF"}
        </button>
      </div>

      {/* Live Attitude & Error HUD */}
      <div className="absolute bottom-3 left-3 z-10 flex gap-3 text-xs font-mono bg-slate-950/80 border border-slate-800 px-3 py-1.5 rounded">
        <span>ROLL: <strong className="text-sky-400">{(hud.imu.roll * 57.3).toFixed(1)}°</strong></span>
        <span>PITCH: <strong className="text-sky-400">{(hud.imu.pitch * 57.3).toFixed(1)}°</strong></span>
        <span>TRACK MAE: <strong className="text-amber-400">{hud.mae_deg.toFixed(2)}°</strong></span>
      </div>

      <Canvas shadows camera={{ position: [0.42, 0.34, 0.42], fov: 42 }}>
        <color attach="background" args={["#0f172a"]} />
        <ambientLight intensity={0.65} />
        <directionalLight position={[2, 4, 2]} intensity={1.15} castShadow />
        <directionalLight position={[-2, 2, -2]} intensity={0.4} />
        <Grid args={[4, 4]} cellSize={0.05} sectionSize={0.25} cellColor="#1e293b" sectionColor="#334155" fadeDistance={2.5} />

        {urdfStatus.error ? (
          <SpiderFallbackModel source="q_act" />
        ) : (
          <>
            <QuadragonURDFModel source="q_act" onStatus={setUrdfStatus} />
            {showGhost && <QuadragonURDFModel source="q_cmd" ghost />}
          </>
        )}

        {showToFInViewport && <LiveToFCloud />}
        <OrbitControls makeDefault target={[0, 0.1, 0]} />
      </Canvas>
    </div>
  );
};
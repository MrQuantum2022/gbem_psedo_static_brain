import React, { useEffect } from "react";
import { TopStatusBar, CommandCenterPanel } from "./components/CommandCenter/CommandCenter";
import { CalibrationPanel } from "./components/CalibrationPanel/CalibrationPanel";
import { IKSolverPanel } from "./components/IKSolverPanel/IKSolverPanel";
import { RecorderPanel } from "./components/RecorderPanel/RecorderPanel";
import { GraphEditor } from "./components/GraphEditor/GraphEditor";
import { FSMStudio } from "./components/FSMStudio/FSMStudio";
import { ToFPanel } from "./components/ToFPanel/ToFPanel";
import { RobotViewport } from "./components/Viewport3D/RobotViewport";
import { connectStudioWS } from "./services/wsClient";
import { StudioTab, useStudioStore } from "./store/useStudioStore";

const TABS: Array<{ id: StudioTab; label: string }> = [
  { id: "command",     label: "Command Center" },
  { id: "calibration", label: "Calibration" },
  { id: "ik",          label: "IK & Procedural" },
  { id: "recorder",    label: "Recorder" },
  { id: "graph",       label: "Motion Editor" },
  { id: "fsm",         label: "FSM & Inspector" },
  { id: "tof",         label: "3D ToF Export" },
];

export default function App() {
  const { activeTab, setActiveTab } = useStudioStore();

  useEffect(() => {
    connectStudioWS();
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-950 text-slate-100">
      <TopStatusBar />

      <div className="flex-1 grid grid-cols-12 gap-3 p-3 min-h-0">
        <section className="col-span-7 h-full min-h-0">
          <RobotViewport />
        </section>

        <aside className="col-span-5 h-full min-h-0 flex flex-col bg-slate-900 rounded-lg border border-slate-800 overflow-hidden">
          <nav className="flex flex-wrap gap-1 p-2 border-b border-slate-800 bg-slate-950/60">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition ${
                  activeTab === t.id
                    ? "bg-amber-500 text-slate-950"
                    : "bg-slate-800/80 text-slate-300 hover:bg-slate-700"
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div className="flex-1 p-3 overflow-y-auto">
            {activeTab === "command" && <CommandCenterPanel />}
            {activeTab === "calibration" && <CalibrationPanel />}
            {activeTab === "ik" && <IKSolverPanel />}
            {activeTab === "recorder" && <RecorderPanel />}
            {activeTab === "graph" && <GraphEditor />}
            {activeTab === "fsm" && <FSMStudio />}
            {activeTab === "tof" && <ToFPanel />}
          </div>
        </aside>
      </div>
    </div>
  );
}
import { create } from "zustand";

export type StudioTab = "command" | "calibration" | "ik" | "recorder" | "graph" | "fsm" | "tof";

export interface PlaybackStatus {
  playing: boolean;
  clip_id: string | null;
  t_sec: number;
  duration: number;
  loop: boolean;
  speed: number;
}

export interface TelemetryFrame {
  ts: number;
  hz: number;
  q_cmd: number[];
  q_act: number[];
  raw_enc: number[];
  imu: { roll: number; pitch: number };
  tof: number[];
  mae_deg: number;
  servo_enable: boolean;
  estop: boolean;
  logging: boolean;
  playback?: PlaybackStatus;
  fsm?: FSMStatus;
  recording_mode?: string | null;
  stats: { transport: string; connected: boolean; dropped_packets: number; robot_ip?: string };
}

export const telemetryRef: { current: TelemetryFrame } = {
  current: {
    ts: 0,
    hz: 0,
    q_cmd: new Array(12).fill(0),
    q_act: new Array(12).fill(0),
    raw_enc: new Array(12).fill(2048),
    imu: { roll: 0, pitch: 0 },
    tof: new Array(64).fill(1.0),
    mae_deg: 0,
    servo_enable: true,
    estop: false,
    logging: false,
    stats: { transport: "mock", connected: false, dropped_packets: 0 },
  },
};

interface StudioState {
  activeTab: StudioTab;
  selectedClipId: string | null;
  wsConnected: boolean;
  showGhost: boolean;
  showToFInViewport: boolean;
  hud: TelemetryFrame;
  lastLogSummary: Record<string, unknown> | null;
  setActiveTab: (tab: StudioTab) => void;
  setSelectedClipId: (id: string | null) => void;
  openClipInEditor: (id: string) => void;
  setWsConnected: (v: boolean) => void;
  setShowGhost: (v: boolean) => void;
  setShowToFInViewport: (v: boolean) => void;
  setHud: (frame: TelemetryFrame) => void;
  setLastLogSummary: (s: Record<string, unknown> | null) => void;
}

export interface FSMStatus {
  running: boolean;
  fsm_id: string | null;
  active_state: string | null;
  prev_state: string | null;
  active_edge_id: string | null;
  blending: boolean;
  blend_pct: number;
  state_elapsed: number;
  tof_min_m: number;
  imu_tilt_deg: number;
  last_transition: string;
}

export const useStudioStore = create<StudioState>((set) => ({
  activeTab: "command",
  selectedClipId: "hifi_wave_starter",
  wsConnected: false,
  showGhost: true,
  showToFInViewport: false,
  hud: telemetryRef.current,
  lastLogSummary: null,
  setActiveTab: (activeTab) => set({ activeTab }),
  setSelectedClipId: (selectedClipId) => set({ selectedClipId }),
  openClipInEditor: (id) => set({ selectedClipId: id, activeTab: "graph" }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setShowGhost: (showGhost) => set({ showGhost }),
  setShowToFInViewport: (showToFInViewport) => set({ showToFInViewport }),
  setHud: (hud) => set({ hud }),
  setLastLogSummary: (lastLogSummary) => set({ lastLogSummary }),
}));


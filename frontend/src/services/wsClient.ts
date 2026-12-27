import { telemetryRef, TelemetryFrame, useStudioStore } from "../store/useStudioStore";

const API_BASE = "http://localhost:8000";
const WS_URL = "ws://localhost:8000/ws";

let ws: WebSocket | null = null;
let lastHudPush = 0;

export function connectStudioWS() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  ws = new WebSocket(WS_URL);
  ws.onopen = () => useStudioStore.getState().setWsConnected(true);
  ws.onclose = () => {
    useStudioStore.getState().setWsConnected(false);
    setTimeout(connectStudioWS, 1500);
  };
  ws.onmessage = (evt) => {
    const frame: TelemetryFrame = JSON.parse(evt.data);
    telemetryRef.current = frame;
    // Throttle React HUD updates to 10 Hz while 3D Viewport reads telemetryRef at 60 FPS
    const now = performance.now();
    if (now - lastHudPush > 100) {
      lastHudPush = now;
      useStudioStore.getState().setHud(frame);
    }
  };
}

export function sendJointsWS(angles: number[]) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "set_joints", angles }));
  }
}

export async function apiPost(path: string, body: unknown) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

export async function apiGet(path: string) {
  const res = await fetch(`${API_BASE}${path}`);
  return res.json();
}

export async function apiDelete(path: string) {
  const res = await fetch(`${API_BASE}${path}`, { method: "DELETE" });
  return res.json();
}
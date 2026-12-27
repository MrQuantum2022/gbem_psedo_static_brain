"""Blender-style F-curve interpolation and clip cleanup operations."""
import math
from typing import Dict, List, Tuple
import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.signal import savgol_filter


def evaluate_clip_curves(clip: dict, fps: int = 50) -> Tuple[List[float], List[List[float]]]:
    """Evaluate a keyframe or dense clip into uniform 50 Hz (times, [N x 12]) curves."""
    keyframes = clip.get("keyframes", [])
    if not keyframes:
        return [0.0], [[0.0] * 12]

    # Sort and enforce strictly increasing timestamps for PCHIP spline safety
    sorted_kf = sorted(keyframes, key=lambda k: float(k["t"]))
    times_raw: List[float] = []
    angles_raw: List[List[float]] = []
    for kf in sorted_kf:
        t = float(kf["t"])
        if times_raw and t <= times_raw[-1]:
            t = times_raw[-1] + 0.005
        times_raw.append(t)
        angles_raw.append([float(v) for v in kf["q"][:12]])

    if len(times_raw) == 1:
        return [times_raw[0]], [angles_raw[0]]

    t_start, t_end = times_raw[0], times_raw[-1]
    duration = max(0.02, t_end - t_start)
    n_samples = max(2, int(round(duration * fps)) + 1)
    t_eval = np.linspace(t_start, t_end, n_samples)

    arr = np.array(angles_raw, dtype=float)  # (K, 12)
    out = np.zeros((n_samples, 12), dtype=float)
    for j in range(12):
        interp = PchipInterpolator(times_raw, arr[:, j])
        out[:, j] = interp(t_eval)

    return [round(float(t), 4) for t in t_eval], [[round(float(v), 5) for v in row] for row in out]


def sample_clip_at(clip: dict, t_sec: float) -> List[float]:
    """Evaluate 12 joint angles at an arbitrary timestamp t_sec using PCHIP splines."""
    keyframes = clip.get("keyframes", [])
    if not keyframes:
        return [0.0] * 12
    sorted_kf = sorted(keyframes, key=lambda k: float(k["t"]))
    if len(sorted_kf) == 1:
        return [float(v) for v in sorted_kf[0]["q"][:12]]

    times: List[float] = []
    vals: List[List[float]] = []
    for kf in sorted_kf:
        t = float(kf["t"])
        if times and t <= times[-1]:
            t = times[-1] + 0.005
        times.append(t)
        vals.append([float(v) for v in kf["q"][:12]])

    t_clamped = max(times[0], min(times[-1], t_sec))
    arr = np.array(vals, dtype=float)
    q = []
    for j in range(12):
        interp = PchipInterpolator(times, arr[:, j])
        q.append(float(interp(t_clamped)))
    return q


def process_clip(clip: dict, op: str, limits: List[List[float]], params: Dict) -> dict:
    """Apply non-destructive Blender-style cleanup operations to a clip dict."""
    updated = dict(clip)
    kfs = sorted(clip.get("keyframes", []), key=lambda k: float(k["t"]))
    if not kfs:
        return updated

    if op == "clamp":
        new_kfs = []
        for kf in kfs:
            q_clamped = [
                round(max(limits[i][0], min(limits[i][1], float(kf["q"][i]))), 5)
                for i in range(12)
            ]
            new_kfs.append({"t": round(float(kf["t"]), 4), "q": q_clamped})
        updated["keyframes"] = new_kfs

    elif op == "smooth":
        # Resample to 50 Hz, apply Savitzky-Golay filter, preserve keyframe density
        window = int(params.get("window", 9))
        poly = int(params.get("polyorder", 3))
        times, dense = evaluate_clip_curves(updated, fps=50)
        arr = np.array(dense, dtype=float)
        n = arr.shape[0]
        if n >= 5:
            win = min(window, n if n % 2 == 1 else n - 1)
            win = max(3, win if win % 2 == 1 else win - 1)
            p_ord = min(poly, win - 1)
            for j in range(12):
                arr[:, j] = savgol_filter(arr[:, j], window_length=win, polyorder=p_ord)

        # If original was sparse keyframes, sample smoothed curve back at original keyframe times
        if len(kfs) < n // 2:
            t_arr = np.array(times)
            new_kfs = []
            for kf in kfs:
                idx = int(np.argmin(np.abs(t_arr - float(kf["t"]))))
                new_kfs.append({"t": round(float(kf["t"]), 4), "q": [round(float(v), 5) for v in arr[idx]]})
            updated["keyframes"] = new_kfs
        else:
            updated["keyframes"] = [
                {"t": times[i], "q": [round(float(v), 5) for v in arr[i]]}
                for i in range(n)
            ]

    elif op == "mirror":
        # Swap Left <-> Right legs in locked 0..11 order: FL(0-2)<->FR(9-11), BL(3-5)<->BR(6-8)
        new_kfs = []
        for kf in kfs:
            q = [float(v) for v in kf["q"]]
            mirrored = [
                -q[9],  q[10], q[11],  # FL <- FR (invert hip yaw)
                -q[6],  q[7],  q[8],   # BL <- BR
                -q[3],  q[4],  q[5],   # BR <- BL
                -q[0],  q[1],  q[2],   # FR <- FL
            ]
            new_kfs.append({"t": round(float(kf["t"]), 4), "q": [round(v, 5) for v in mirrored]})
        updated["keyframes"] = new_kfs

    elif op == "loop_blend":
        # Smooth cosine cross-fade over the last blend_sec into keyframe 0 pose
        blend_sec = float(params.get("blend_sec", 0.35))
        times, dense = evaluate_clip_curves(updated, fps=50)
        if len(times) >= 4:
            t_end = times[-1]
            q0 = np.array(dense[0], dtype=float)
            arr = np.array(dense, dtype=float)
            for i, t in enumerate(times):
                rem = t_end - t
                if rem <= blend_sec:
                    u = 1.0 - (rem / max(1e-4, blend_sec))
                    w = 0.5 * (1.0 - math.cos(math.pi * u))  # Cosine ease 0 -> 1
                    arr[i] = (1.0 - w) * arr[i] + w * q0
            updated["keyframes"] = [
                {"t": times[i], "q": [round(float(v), 5) for v in arr[i]]}
                for i in range(len(times))
            ]
            updated["loop"] = True

    elif op == "simplify":
        # Decimate dense 50 Hz recording into clean draggable F-curve keyframes
        target_count = max(3, int(params.get("keyframes", 12)))
        times, dense = evaluate_clip_curves(updated, fps=50)
        idxs = np.unique(np.round(np.linspace(0, len(times) - 1, target_count)).astype(int))
        updated["keyframes"] = [
            {"t": times[i], "q": dense[i]} for i in idxs
        ]
        updated["type"] = "keyframe"

    elif op == "time_scale":
        scale = max(0.25, min(4.0, float(params.get("scale", 1.0))))
        t0 = float(kfs[0]["t"])
        updated["keyframes"] = [
            {"t": round((float(kf["t"]) - t0) * scale, 4), "q": [round(float(v), 5) for v in kf["q"]]}
            for kf in kfs
        ]

    updated["duration"] = round(float(updated["keyframes"][-1]["t"]), 4) if updated["keyframes"] else 0.0
    return updated
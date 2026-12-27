"""Virtual 12-DoF Quadragon V3 simulator for full home testing without hardware."""
import math
import time
from typing import List, Optional
from .base_transport import BaseTransport
from .protocol import RawTelemetry


class MockSimTransport(BaseTransport):
    name = "mock"

    def __init__(self, calibration: dict):
        self._connected = False
        self._cal = calibration
        self._target_rad = [0.0] * 12
        self._actual_rad = [0.0] * 12
        self._servo_enabled = True
        self._last_t = time.perf_counter()
        self._t0 = self._last_t
        self._slew_rate_rad_s = 4.5  # Realistic MG995 loaded slew ceiling

    def connect(self, **kwargs) -> bool:
        self._connected = True
        self._last_t = time.perf_counter()
        return True

    def disconnect(self) -> None:
        self._connected = False

    def is_connected(self) -> bool:
        return self._connected

    def send_command(self, pulses_us: List[int], servo_enable: bool, estop: bool) -> None:
        self._servo_enabled = servo_enable and not estop
        if not self._servo_enabled:
            return
        k_us = 2000.0 / math.pi
        for i, joint in enumerate(self._cal["joints"]):
            d = joint["direction"]
            self._target_rad[i] = ((pulses_us[i] - 1500.0) / k_us) * d

    def read_telemetry(self) -> Optional[RawTelemetry]:
        if not self._connected:
            return None

        now = time.perf_counter()
        dt = min(0.05, max(0.001, now - self._last_t))
        self._last_t = now
        elapsed = now - self._t0

        # Simulate first-order MG995 response lag + slew clamp
        max_step = self._slew_rate_rad_s * dt
        for i in range(12):
            if self._servo_enabled:
                err = self._target_rad[i] - self._actual_rad[i]
                step = max(-max_step, min(max_step, err * 0.35))
                self._actual_rad[i] += step

        # Convert simulated radians back into wrapped 12-bit AS5600 ticks
        encoders: List[int] = []
        for i, joint in enumerate(self._cal["joints"]):
            ticks = int(round((self._actual_rad[i] * joint["direction"]) * (4096.0 / (2.0 * math.pi))))
            raw = (joint["zero_offset"] + ticks) % 4096
            encoders.append(raw)

        # Gentle breathing body tilt + synthetic 8x8 ToF obstacle wave
        roll = 0.03 * math.sin(elapsed * 0.9)
        pitch = 0.025 * math.cos(elapsed * 0.7)
        ax = -9.81 * math.sin(pitch)
        ay = 9.81 * math.sin(roll) * math.cos(pitch)
        az = 9.81 * math.cos(roll) * math.cos(pitch)

        tof_grid: List[float] = []
        for r in range(8):
            for c in range(8):
                # Simulated flat wall at 1.1 m with a closer moving hand/box blob
                dist = 1.15 - 0.15 * (r / 7.0)
                if 2 <= r <= 5 and 2 <= c <= 5:
                    dist = 0.42 + 0.12 * math.sin(elapsed * 1.4)
                tof_grid.append(round(dist, 3))

        return RawTelemetry(
            encoders=encoders,
            accel=(ax, ay, az),
            gyro=(0.0, 0.0, 0.0),
            tof_grid=tof_grid,
        )
"""Unified binary packet framing shared across USB Serial & ESP32 Wi-Fi UDP."""
from dataclasses import dataclass
import struct
from typing import List, Optional, Tuple

# Robot -> PC Telemetry Packet (39 bytes, matches Dissertation Table 5.1)
# <2B (0xAA, 0x55) | 12H (AS5600 raw 0..4095) | 6h (ax,ay,az,gx,gy,gz * 1000) | 1B (XOR)
TELEM_HEADER = (0xAA, 0x55)
TELEM_STRUCT = struct.Struct("<2B12H6hB")
TELEM_SIZE = TELEM_STRUCT.size  # 39 bytes

# PC -> Robot Command Packet (28 bytes)
# <2B (0xBB, 0x66) | 1B (flags) | 12H (target pulse us 500..2500) | 1B (XOR)
CMD_HEADER = (0xBB, 0x66)
CMD_STRUCT = struct.Struct("<2BB12HB")
CMD_SIZE = CMD_STRUCT.size  # 28 bytes

FLAG_SERVO_ENABLE = 1 << 0
FLAG_ESTOP        = 1 << 1
FLAG_NEUTRAL      = 1 << 2

# ESP32 VL53L5CX -> PC ToF Packet (131 bytes: 2B hdr + 64 uint16 mm + 1B XOR)
TOF_HEADER = (0xCC, 0x77)
TOF_STRUCT = struct.Struct("<2B64HB")
TOF_SIZE = TOF_STRUCT.size  # 131 bytes


def unpack_tof(frame: bytes) -> Optional[List[float]]:
    if len(frame) != TOF_SIZE:
        return None
    if frame[0] != TOF_HEADER[0] or frame[1] != TOF_HEADER[1]:
        return None
    if xor_checksum(frame[:-1]) != frame[-1]:
        return None
    unpacked = TOF_STRUCT.unpack(frame)
    # Convert mm -> meters (0 mm invalid readings stay 0.0 and are skipped by ToFProcessor)
    return [round(v / 1000.0, 3) for v in unpacked[2:66]]

@dataclass
class RawTelemetry:
    encoders: List[int]                 # 12 raw AS5600 ticks (0..4095)
    accel: Tuple[float, float, float]   # m/s^2 (ax, ay, az)
    gyro: Tuple[float, float, float]    # rad/s (gx, gy, gz)
    tof_grid: Optional[List[float]] = None  # Optional 64-element 8x8 ToF depths (m)


def xor_checksum(payload: bytes) -> int:
    acc = 0
    for b in payload:
        acc ^= b
    return acc & 0xFF


def pack_command(pulses_us: List[int], servo_enable: bool, estop: bool, neutral: bool = False) -> bytes:
    flags = 0
    if servo_enable and not estop:
        flags |= FLAG_SERVO_ENABLE
    if estop:
        flags |= FLAG_ESTOP
    if neutral:
        flags |= FLAG_NEUTRAL

    clamped = [max(500, min(2500, int(p))) for p in pulses_us[:12]]
    body = struct.pack("<2BB12H", CMD_HEADER[0], CMD_HEADER[1], flags, *clamped)
    return body + bytes([xor_checksum(body)])


def unpack_telemetry(frame: bytes) -> Optional[RawTelemetry]:
    if len(frame) != TELEM_SIZE:
        return None
    if frame[0] != TELEM_HEADER[0] or frame[1] != TELEM_HEADER[1]:
        return None
    if xor_checksum(frame[:-1]) != frame[-1]:
        return None

    unpacked = TELEM_STRUCT.unpack(frame)
    encoders = list(unpacked[2:14])
    ax, ay, az, gx, gy, gz = [v / 1000.0 for v in unpacked[14:20]]
    return RawTelemetry(encoders=encoders, accel=(ax, ay, az), gyro=(gx, gy, gz))
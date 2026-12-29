"""ESP32 Wi-Fi UDP bridge transport (RP2040 39B telemetry + VL53L5CX 131B ToF)."""
import socket
from typing import List, Optional
from .base_transport import BaseTransport
from .protocol import (
    TELEM_SIZE,
    TOF_SIZE,
    RawTelemetry,
    pack_command,
    unpack_telemetry,
    unpack_tof,
)


class ESP32UDPTransport(BaseTransport):
    name = "udp"

    def __init__(self):
        self._sock: Optional[socket.socket] = None
        self._robot_ip = "192.168.4.1"
        self._cmd_port = 4210
        self._telem_port = 4211
        self._dropped = 0
        self._connected = False
        self._latest_tof: Optional[List[float]] = None

    def connect(self, host: str = "192.168.4.1", cmd_port: int = 4210, telem_port: int = 4211, **kwargs) -> bool:
        self.disconnect()
        try:
            self._robot_ip = host
            self._cmd_port = cmd_port
            self._telem_port = telem_port
            self._sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            self._sock.bind(("0.0.0.0", telem_port))
            self._sock.setblocking(False)
            self._dropped = 0
            self._connected = True
            return True
        except Exception:
            self.disconnect()
            return False

    def disconnect(self) -> None:
        if self._sock:
            self._sock.close()
        self._sock = None
        self._connected = False

    def is_connected(self) -> bool:
        return self._connected and self._sock is not None

    def send_command(self, pulses_us: List[int], servo_enable: bool, estop: bool) -> None:
        if not self.is_connected():
            return
        pkt = pack_command(pulses_us, servo_enable=servo_enable, estop=estop)
        try:
            self._sock.sendto(pkt, (self._robot_ip, self._cmd_port))
        except Exception:
            pass

    def read_telemetry(self) -> Optional[RawTelemetry]:
        if not self.is_connected():
            return None
        latest_rp: Optional[RawTelemetry] = None
        got_tof = False

        while True:
            try:
                data, _ = self._sock.recvfrom(1024)
            except BlockingIOError:
                break
            except Exception:
                break

            if len(data) == TELEM_SIZE:
                parsed = unpack_telemetry(data)
                if parsed is not None:
                    latest_rp = parsed
                else:
                    self._dropped += 1
            elif len(data) == TOF_SIZE:
                tof = unpack_tof(data)
                if tof is not None:
                    self._latest_tof = tof
                    got_tof = True
                else:
                    self._dropped += 1

        if latest_rp is not None:
            latest_rp.tof_grid = self._latest_tof
            return latest_rp

        # Allows testing ESP32 + VL53L5CX solo before RP2040 UART is connected
        if got_tof and self._latest_tof is not None:
            return RawTelemetry(
                encoders=[2048] * 12,
                accel=(0.0, 0.0, 9.81),
                gyro=(0.0, 0.0, 0.0),
                tof_grid=self._latest_tof,
            )
        return None

    def get_stats(self) -> dict:
        return {
            "transport": self.name,
            "connected": self.is_connected(),
            "robot_ip": self._robot_ip,
            "dropped_packets": self._dropped,
        }
"""USB-CDC serial transport for RP2040 binary HAL (39B telemetry / 28B command)."""
from typing import List, Optional
import serial
from .base_transport import BaseTransport
from .protocol import TELEM_HEADER, TELEM_SIZE, RawTelemetry, pack_command, unpack_telemetry


class SerialTransport(BaseTransport):
    name = "serial"

    def __init__(self):
        self._ser: Optional[serial.Serial] = None
        self._buf = bytearray()
        self._dropped = 0

    def connect(self, port: str = "/dev/ttyACM0", baudrate: int = 115200, **kwargs) -> bool:
        self.disconnect()
        try:
            self._ser = serial.Serial(port=port, baudrate=baudrate, timeout=0.005)
            self._buf.clear()
            self._dropped = 0
            return True
        except Exception:
            self._ser = None
            return False

    def disconnect(self) -> None:
        if self._ser and self._ser.is_open:
            self._ser.close()
        self._ser = None

    def is_connected(self) -> bool:
        return bool(self._ser and self._ser.is_open)

    def send_command(self, pulses_us: List[int], servo_enable: bool, estop: bool) -> None:
        if not self.is_connected():
            return
        pkt = pack_command(pulses_us, servo_enable=servo_enable, estop=estop)
        try:
            self._ser.write(pkt)
        except Exception:
            self.disconnect()

    def read_telemetry(self) -> Optional[RawTelemetry]:
        if not self.is_connected():
            return None
        try:
            waiting = self._ser.in_waiting
            if waiting > 0:
                self._buf.extend(self._ser.read(waiting))
        except Exception:
            self.disconnect()
            return None

        latest: Optional[RawTelemetry] = None
        while len(self._buf) >= TELEM_SIZE:
            if self._buf[0] != TELEM_HEADER[0] or self._buf[1] != TELEM_HEADER[1]:
                del self._buf[0]
                continue
            frame = bytes(self._buf[:TELEM_SIZE])
            parsed = unpack_telemetry(frame)
            if parsed is not None:
                latest = parsed
                del self._buf[:TELEM_SIZE]
            else:
                self._dropped += 1
                del self._buf[0]
        return latest

    def get_stats(self) -> dict:
        return {"transport": self.name, "connected": self.is_connected(), "dropped_packets": self._dropped}
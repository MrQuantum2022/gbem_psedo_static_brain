from abc import ABC, abstractmethod
from typing import List, Optional
from .protocol import RawTelemetry


class BaseTransport(ABC):
    name: str = "base"

    @abstractmethod
    def connect(self, **kwargs) -> bool:
        ...

    @abstractmethod
    def disconnect(self) -> None:
        ...

    @abstractmethod
    def is_connected(self) -> bool:
        ...

    @abstractmethod
    def send_command(self, pulses_us: List[int], servo_enable: bool, estop: bool) -> None:
        ...

    @abstractmethod
    def read_telemetry(self) -> Optional[RawTelemetry]:
        ...

    def get_stats(self) -> dict:
        return {"transport": self.name, "connected": self.is_connected(), "dropped_packets": 0}
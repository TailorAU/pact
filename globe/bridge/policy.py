"""
Clean-room Stage 3 policy contracts for the optional PACT Globe loopback teleop bridge.
All enforcement stubs raise NotImplementedError until Stage 5 (REQ-PG-TELEOP-002..008).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class TeleopBridgeConfig:
    robot_id: str
    mode: str  # "sim" | "hardware"
    allowed_origins: tuple[str, ...]
    max_vx_mps: float = 0.3
    max_vy_ratio: float = 0.45
    geofence_radius_m: float = 50.0
    deadman_timeout_ms: int = 300
    expected_mandate_id: str | None = None
    auth_token: str | None = None


@dataclass(frozen=True)
class EffectiveCommand:
    vx: float
    vy: float
    yaw: float
    posture: str
    estop: bool


class TeleopSafetyController:
    """Fail-closed teleop policy controller stubbed for Stage 3 skeleton."""

    def __init__(self, config: TeleopBridgeConfig) -> None:
        self.config = config
        self.estop_latched: bool = True

    def validate_origin_and_token(self, origin: str | None, token: str | None) -> int | None:
        raise NotImplementedError("REQ-PG-TELEOP-008: validate_origin_and_token pending Stage 5")

    def apply_command(self, client_id: str, payload: dict[str, Any], now_monotonic_s: float) -> bool:
        raise NotImplementedError("REQ-PG-TELEOP-002/006/008: apply_command pending Stage 5")

    def check_watchdog(self, now_monotonic_s: float) -> bool:
        raise NotImplementedError("REQ-PG-TELEOP-004: check_watchdog pending Stage 5")

    def effective_cmd(self, now_monotonic_s: float) -> EffectiveCommand:
        raise NotImplementedError("REQ-PG-TELEOP-004/008: effective_cmd pending Stage 5")

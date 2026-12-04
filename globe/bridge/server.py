"""Optional loopback WebSocket bridge CLI entrypoint for PACT Globe (Stage 5)."""

from __future__ import annotations

import argparse
import ipaddress
import json
import sys

try:
    from .policy import TeleopBridgeConfig, TeleopSafetyController
except ImportError:
    from policy import TeleopBridgeConfig, TeleopSafetyController  # type: ignore[no-redef]


def is_loopback_host(host: str) -> bool:
    cleaned = host.strip().lower()
    if cleaned == "localhost":
        return True
    if cleaned.startswith("[") or cleaned.endswith("]"):
        if not (cleaned.startswith("[") and cleaned.endswith("]")):
            return False
        try:
            return ipaddress.IPv6Address(cleaned[1:-1]) == ipaddress.IPv6Address("::1")
        except ValueError:
            return False
    try:
        addr = ipaddress.ip_address(cleaned)
    except ValueError:
        return False
    return addr in {ipaddress.IPv4Address("127.0.0.1"), ipaddress.IPv6Address("::1")}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PACT Globe optional loopback teleop bridge")
    parser.add_argument("--host", default="127.0.0.1", help="Loopback bind host (must remain loopback)")
    parser.add_argument("--port", type=int, default=8765, help="Loopback WebSocket port (1-65535)")
    parser.add_argument("--mode", choices=("sim", "hardware"), default="sim", help="Target actuation mode")
    parser.add_argument("--robot-id", default="unitree-h1-01", help="Target robot identifier")
    parser.add_argument(
        "--allowed-origin",
        action="append",
        dest="allowed_origins",
        help="Explicit allow-listed browser Origin (may be repeated)",
    )
    parser.add_argument("--max-vx", type=float, default=0.3, help="Maximum forward/Euclidean speed (m/s)")
    parser.add_argument("--geofence-radius", type=float, default=50.0, help="Geofence radius (m)")
    parser.add_argument("--mandate-id", default=None, help="Optional expected hardware mandate ID")
    parser.add_argument("--auth-token", default=None, help="Optional shared loopback session token")
    parser.add_argument("--check-only", action="store_true", help="Validate loopback config and exit 0")
    args = parser.parse_args(argv)

    if not is_loopback_host(args.host):
        print("Refusing non-loopback bind host", file=sys.stderr)
        return 2
    if not (1 <= args.port <= 65535):
        print("Refusing out-of-range port (must be 1-65535)", file=sys.stderr)
        return 2

    origins = tuple(args.allowed_origins) if args.allowed_origins else ("http://127.0.0.1:8080",)
    try:
        config = TeleopBridgeConfig(
            robot_id=args.robot_id,
            mode=args.mode,
            allowed_origins=origins,
            max_vx_mps=args.max_vx,
            geofence_radius_m=args.geofence_radius,
            expected_mandate_id=args.mandate_id,
            auth_token=args.auth_token,
        )
        controller = TeleopSafetyController(config)
    except ValueError as exc:
        print(f"Invalid loopback bridge configuration: {exc}", file=sys.stderr)
        return 2

    summary = {
        "status": "ready" if args.check_only else "configured",
        "host": args.host,
        "port": args.port,
        "mode": config.mode,
        "robot_id": config.robot_id,
        "estop_latched": controller.estop_latched,
    }
    print(json.dumps(summary))
    return 0


if __name__ == "__main__":
    sys.exit(main())

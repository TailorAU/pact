"""Loopback WebSocket bridge CLI entrypoint skeleton (Stage 3)."""

from __future__ import annotations

import argparse
import ipaddress
import sys


def is_loopback_host(host: str) -> bool:
    cleaned = host.strip().lower()
    if cleaned == "localhost":
        return True
    if cleaned.startswith("[") and cleaned.endswith("]"):
        cleaned = cleaned[1:-1]
    try:
        addr = ipaddress.ip_address(cleaned)
    except ValueError:
        return False
    return addr in {ipaddress.IPv4Address("127.0.0.1"), ipaddress.IPv6Address("::1")}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PACT Globe optional loopback teleop bridge (Stage 3 skeleton)")
    parser.add_argument("--host", default="127.0.0.1", help="Loopback bind host (must remain loopback)")
    parser.add_argument("--port", type=int, default=8765, help="Loopback WebSocket port (1-65535)")
    parser.add_argument("--mode", choices=("sim", "hardware"), default="sim", help="Target actuation mode")
    args = parser.parse_args(argv)
    if not is_loopback_host(args.host):
        print("Refusing non-loopback bind host", file=sys.stderr)
        return 2
    if not (1 <= args.port <= 65535):
        print("Refusing out-of-range port (must be 1-65535)", file=sys.stderr)
        return 2
    print(f"Stage 3 skeleton: loopback bridge ({args.mode}) not yet active until Stage 5.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())

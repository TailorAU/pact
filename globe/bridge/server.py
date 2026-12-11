"""Optional loopback RFC 6455 WebSocket bridge server & CLI entrypoint for PACT Globe (Stage 5)."""

from __future__ import annotations

import argparse
import asyncio
import base64
from dataclasses import dataclass, field
import hashlib
import ipaddress
import json
import math
import signal
import struct
import sys
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

try:
    from .policy import TeleopBridgeConfig, TeleopSafetyController, _is_strict_finite_number
except ImportError:
    from policy import TeleopBridgeConfig, TeleopSafetyController, _is_strict_finite_number  # type: ignore[no-redef]

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_HTTP_HEADER_BYTES = 16 * 1024
MAX_WS_PAYLOAD_BYTES = 64 * 1024
HANDSHAKE_TIMEOUT_S = 5.0
WATCHDOG_POLL_INTERVAL_S = 0.02
DEFAULT_ALLOWED_ORIGINS = ("http://127.0.0.1:8080", "http://localhost:8080")

OPCODE_CONTINUATION = 0x0
OPCODE_TEXT = 0x1
OPCODE_BINARY = 0x2
OPCODE_CLOSE = 0x8
OPCODE_PING = 0x9
OPCODE_PONG = 0xA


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


def _normalize_bind_host(host: str) -> str:
    cleaned = host.strip()
    if cleaned.startswith("[") and cleaned.endswith("]"):
        return cleaned[1:-1]
    return cleaned


def _encode_ws_frame(opcode: int, payload: bytes = b"") -> bytes:
    header = bytearray()
    header.append(0x80 | (opcode & 0x0F))
    length = len(payload)
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", length))
    return bytes(header) + payload


def _encode_close_frame(code: int, reason: str = "") -> bytes:
    reason_bytes = reason.encode("utf-8")[:123]
    return _encode_ws_frame(OPCODE_CLOSE, struct.pack("!H", code) + reason_bytes)


class _WsProtocolError(Exception):
    def __init__(self, close_code: int, reason: str) -> None:
        super().__init__(reason)
        self.close_code = close_code
        self.reason = reason


@dataclass
class _ConnectedClient:
    client_id: str
    writer: asyncio.StreamWriter
    write_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    closed: bool = False

    async def send_frame(self, frame: bytes) -> bool:
        if self.closed:
            return False
        async with self.write_lock:
            if self.closed:
                return False
            try:
                self.writer.write(frame)
                await self.writer.drain()
                return True
            except (ConnectionError, OSError, asyncio.CancelledError):
                self.closed = True
                return False

    async def send_json(self, obj: dict[str, Any]) -> bool:
        data = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        return await self.send_frame(_encode_ws_frame(OPCODE_TEXT, data))

    async def send_close(self, code: int = 1000, reason: str = "") -> bool:
        """Send an RFC 6455 Close frame at most once and mark the client closed."""
        if self.closed:
            return False
        async with self.write_lock:
            if self.closed:
                return False
            self.closed = True
            try:
                self.writer.write(_encode_close_frame(code, reason))
                await self.writer.drain()
                return True
            except (ConnectionError, OSError, asyncio.CancelledError):
                return False

    async def close(self, code: int = 1000, reason: str = "") -> None:
        await self.send_close(code, reason)
        try:
            self.writer.close()
            await self.writer.wait_closed()
        except (ConnectionError, OSError):
            pass


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-standard JSON constant forbidden: {token}")


def _extract_cmd_ts_ms(raw: Any) -> int | None:
    if _is_strict_finite_number(raw):
        val = float(raw)
        if 0.0 <= val <= 9e15:
            return int(math.floor(val))
    return None


class TeleopWebSocketServer:
    """Stdlib-only Python 3.12 asyncio RFC 6455 loopback WebSocket teleop bridge."""

    def __init__(
        self,
        host: str,
        port: int,
        controller: TeleopSafetyController,
    ) -> None:
        if not is_loopback_host(host):
            raise ValueError("Refusing non-loopback bind host")
        if not isinstance(port, int) or isinstance(port, bool) or not (0 <= port <= 65535):
            raise ValueError("Refusing out-of-range port (must be 0-65535)")
        self.host = _normalize_bind_host(host)
        self.requested_port = port
        self.port: int = port
        self.controller = controller
        self._server: asyncio.AbstractServer | None = None
        self._watchdog_task: asyncio.Task[None] | None = None
        self._clients: dict[str, _ConnectedClient] = {}
        self._client_seq = 0
        self._last_state_cmd_ts_ms = int(time.time() * 1000)
        self._last_pose_mono_s: float | None = None

    def build_state_payload(self, reason: str, min_cmd_ts_ms: int | None = None) -> dict[str, Any]:
        now_ms = int(time.time() * 1000)
        cmd_ts = max(now_ms, self._last_state_cmd_ts_ms)
        if min_cmd_ts_ms is not None and min_cmd_ts_ms > cmd_ts:
            cmd_ts = min_cmd_ts_ms
        self._last_state_cmd_ts_ms = cmd_ts

        eff = self.controller.effective_cmd(time.monotonic())
        is_hw = self.controller.config.wire_mode == "hardware"
        lat: float | None
        lon: float | None
        if is_hw:
            lat, lon = None, None
        else:
            lat, lon = self.controller.current_geo_coords()

        return {
            "type": "teleop.state",
            "estop": bool(eff.estop or self.controller.estop_latched),
            "cmd_ts": int(cmd_ts),
            "mode": self.controller.config.wire_mode,
            "robot_id": self.controller.config.robot_id,
            "lat": lat,
            "lon": lon,
            "deadman_ms": self.controller.deadman_ms,
            "reason": reason,
            "camera_url": self.controller.config.camera_url,
            "vx": float(eff.vx),
            "vy": float(eff.vy),
            "yaw": float(eff.yaw),
            "posture": eff.posture,
            "max_vx_mps": float(self.controller.effective_max_vx_mps),
            "geofence_radius_m": float(self.controller.effective_geofence_radius_m),
        }

    async def broadcast_state(self, reason: str, min_cmd_ts_ms: int | None = None) -> None:
        payload = self.build_state_payload(reason, min_cmd_ts_ms=min_cmd_ts_ms)
        clients = list(self._clients.values())
        if not clients:
            return
        await asyncio.gather(*(c.send_json(payload) for c in clients), return_exceptions=True)

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._handle_connection, self.host, self.requested_port)
        sockets = self._server.sockets
        if sockets:
            sockname = sockets[0].getsockname()
            self.port = int(sockname[1])
        self._watchdog_task = asyncio.create_task(self._watchdog_loop(), name="teleop-deadman-watchdog")

    async def stop(self) -> None:
        if self._watchdog_task is not None:
            self._watchdog_task.cancel()
            try:
                await self._watchdog_task
            except asyncio.CancelledError:
                pass
            self._watchdog_task = None

        clients = list(self._clients.values())
        self._clients.clear()
        if clients:
            await asyncio.gather(*(c.close(1001, "bridge shutdown") for c in clients), return_exceptions=True)

        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    async def _watchdog_loop(self) -> None:
        while True:
            await asyncio.sleep(WATCHDOG_POLL_INTERVAL_S)
            if not self.controller.estop_latched:
                now_mono = time.monotonic()
                if self.controller.check_watchdog(now_mono):
                    self._last_pose_mono_s = None
                    await self.broadcast_state("deadman_timeout")

    async def _read_http_upgrade(
        self,
        reader: asyncio.StreamReader,
    ) -> tuple[str, dict[str, list[str]]] | None:
        try:
            raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=HANDSHAKE_TIMEOUT_S)
        except (asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError, OSError):
            return None
        if len(raw) > MAX_HTTP_HEADER_BYTES:
            return None
        try:
            text = raw.decode("iso-8859-1")
        except UnicodeDecodeError:
            return None

        lines = text.split("\r\n")
        if not lines:
            return None
        req_parts = lines[0].split(" ")
        if len(req_parts) != 3 or req_parts[0] != "GET" or not req_parts[2].startswith("HTTP/1.1"):
            return None
        target = req_parts[1]
        headers: dict[str, list[str]] = {}
        for line in lines[1:]:
            if not line:
                continue
            if ":" not in line:
                return None
            name, val = line.split(":", 1)
            key = name.strip().lower()
            headers.setdefault(key, []).append(val.strip())
        return (target, headers)

    @staticmethod
    def _extract_token(target: str, headers: dict[str, list[str]]) -> str | None:
        auth_vals = headers.get("authorization")
        if auth_vals:
            if len(auth_vals) != 1:
                return None
            auth = auth_vals[0]
            if auth[:7].lower() == "bearer ":
                return auth[7:].strip() or None
            return None
        parsed = urlsplit(target)
        if parsed.query:
            qs = parse_qs(parsed.query, keep_blank_values=True)
            tokens = qs.get("token")
            if tokens and len(tokens) == 1:
                return tokens[0]
        return None

    async def _read_ws_message(self, reader: asyncio.StreamReader, client: _ConnectedClient) -> str | None:
        fragments: list[bytes] = []
        total_len = 0
        expecting_continuation = False

        while True:
            try:
                head = await reader.readexactly(2)
            except (asyncio.IncompleteReadError, ConnectionError, OSError):
                return None

            b0, b1 = head[0], head[1]
            fin = bool(b0 & 0x80)
            rsv = b0 & 0x70
            opcode = b0 & 0x0F
            masked = bool(b1 & 0x80)
            length = b1 & 0x7F

            if rsv != 0:
                raise _WsProtocolError(1002, "non-zero RSV bits")
            if not masked:
                raise _WsProtocolError(1002, "client frames must be masked")

            is_control = opcode >= 0x8
            if is_control and (not fin or length > 125):
                raise _WsProtocolError(1002, "invalid control frame")

            if length == 126:
                try:
                    length = struct.unpack("!H", await reader.readexactly(2))[0]
                except (asyncio.IncompleteReadError, ConnectionError, OSError):
                    return None
            elif length == 127:
                try:
                    length = struct.unpack("!Q", await reader.readexactly(8))[0]
                except (asyncio.IncompleteReadError, ConnectionError, OSError):
                    return None

            if length > MAX_WS_PAYLOAD_BYTES:
                raise _WsProtocolError(1009, "payload too large")

            try:
                mask_key = await reader.readexactly(4)
                raw_payload = await reader.readexactly(length) if length > 0 else b""
            except (asyncio.IncompleteReadError, ConnectionError, OSError):
                return None

            payload = bytes(byte ^ mask_key[idx & 3] for idx, byte in enumerate(raw_payload))

            if opcode == OPCODE_CLOSE:
                await client.send_close(1000, "")
                return None
            if opcode == OPCODE_PING:
                await client.send_frame(_encode_ws_frame(OPCODE_PONG, payload))
                continue
            if opcode == OPCODE_PONG:
                continue

            if opcode == OPCODE_TEXT:
                if expecting_continuation:
                    raise _WsProtocolError(1002, "unexpected text frame mid-fragment")
                total_len = len(payload)
                if total_len > MAX_WS_PAYLOAD_BYTES:
                    raise _WsProtocolError(1009, "message too large")
                if fin:
                    try:
                        return payload.decode("utf-8")
                    except UnicodeDecodeError as exc:
                        raise _WsProtocolError(1007, "invalid UTF-8") from exc
                fragments = [payload]
                expecting_continuation = True
                continue

            if opcode == OPCODE_CONTINUATION:
                if not expecting_continuation:
                    raise _WsProtocolError(1002, "unexpected continuation frame")
                total_len += len(payload)
                if total_len > MAX_WS_PAYLOAD_BYTES:
                    raise _WsProtocolError(1009, "message too large")
                fragments.append(payload)
                if fin:
                    assembled = b"".join(fragments)
                    try:
                        return assembled.decode("utf-8")
                    except UnicodeDecodeError as exc:
                        raise _WsProtocolError(1007, "invalid UTF-8") from exc
                continue

            if opcode == OPCODE_BINARY:
                raise _WsProtocolError(1003, "binary frames unsupported")
            raise _WsProtocolError(1002, "unknown opcode")

    async def _handle_connection(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        upgrade = await self._read_http_upgrade(reader)
        if upgrade is None:
            try:
                writer.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                await writer.drain()
                writer.close()
                await writer.wait_closed()
            except (ConnectionError, OSError):
                pass
            return

        target, headers = upgrade
        upgrade_hdr = ",".join(headers.get("upgrade", [])).lower()
        conn_tokens = {tok.strip().lower() for hdr in headers.get("connection", []) for tok in hdr.split(",")}
        ws_version = headers.get("sec-websocket-version", [""])[0]
        ws_keys = headers.get("sec-websocket-key", [])

        if upgrade_hdr != "websocket" or "upgrade" not in conn_tokens or ws_version != "13" or len(ws_keys) != 1 or not ws_keys[0]:
            try:
                writer.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                await writer.drain()
                writer.close()
                await writer.wait_closed()
            except (ConnectionError, OSError):
                pass
            return

        ws_key = ws_keys[0]
        accept_val = base64.b64encode(hashlib.sha1((ws_key + WS_GUID).encode("ascii")).digest()).decode("ascii")
        handshake_resp = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept_val}\r\n"
            "\r\n"
        ).encode("ascii")

        origin_vals = headers.get("origin", [])
        origin = origin_vals[0] if len(origin_vals) == 1 else None
        token = self._extract_token(target, headers)
        close_code = self.controller.validate_origin_and_token(origin, token)

        if close_code is not None:
            # Complete upgrade ONLY to immediately deliver normative RFC 6455 WS close code 1008
            # with zero telemetry broadcast and zero frames read (REQ-PG-TELEOP-008).
            try:
                writer.write(handshake_resp + _encode_close_frame(close_code, "policy violation"))
                await writer.drain()
                writer.close()
                await writer.wait_closed()
            except (ConnectionError, OSError):
                pass
            return

        try:
            writer.write(handshake_resp)
            await writer.drain()
        except (ConnectionError, OSError):
            return

        self._client_seq += 1
        client_id = f"client-{self._client_seq}"
        client = _ConnectedClient(client_id=client_id, writer=writer)
        self._clients[client_id] = client

        try:
            # Broadcast immediate initial teleop.state on connect (boots E-Stop latched).
            await client.send_json(self.build_state_payload("connected"))

            while True:
                try:
                    raw_text = await self._read_ws_message(reader, client)
                except _WsProtocolError as exc:
                    await client.close(exc.close_code, exc.reason)
                    break
                if raw_text is None:
                    break
                await self._handle_client_text(client, raw_text)
        finally:
            self._clients.pop(client_id, None)
            was_pilot = self.controller.active_pilot_id == client_id
            if was_pilot:
                self.controller.release_pilot(client_id)
                self._last_pose_mono_s = None
                await self.broadcast_state("pilot_disconnected")
            await client.close(1000, "")

    async def _handle_client_text(self, client: _ConnectedClient, raw_text: str) -> None:
        try:
            parsed = json.loads(raw_text, parse_constant=_reject_json_constant)
        except ValueError:
            await client.send_json(self.build_state_payload("invalid_frame"))
            return

        if not isinstance(parsed, dict):
            await client.send_json(self.build_state_payload("invalid_frame"))
            return

        msg_type = parsed.get("type")
        incoming_ts_ms = _extract_cmd_ts_ms(parsed.get("cmd_ts"))
        now_mono = time.monotonic()
        is_observer = self.controller.active_pilot_id is not None and client.client_id != self.controller.active_pilot_id

        if msg_type == "teleop.limits":
            ok = self.controller.update_limits(
                client.client_id,
                parsed.get("max_vx_mps"),
                parsed.get("geofence_radius_m"),
            )
            if ok:
                await self.broadcast_state("limits_updated", min_cmd_ts_ms=incoming_ts_ms)
            else:
                await client.send_json(self.build_state_payload("limits_rejected", min_cmd_ts_ms=incoming_ts_ms))
            return

        if msg_type == "teleop.estop":
            estop_edge = parsed.get("estop_edge", True)
            policy_payload: dict[str, Any] = {
                "estop": True,
                "estop_edge": estop_edge is True,
            }
            if incoming_ts_ms is not None:
                policy_payload["cmd_ts"] = incoming_ts_ms
            accepted = self.controller.apply_command(client.client_id, policy_payload, now_mono)
            if accepted:
                self._last_pose_mono_s = None
                await self.broadcast_state(
                    "observer_estop" if is_observer else "pilot_estop",
                    min_cmd_ts_ms=incoming_ts_ms,
                )
            else:
                await client.send_json(self.build_state_payload("invalid_frame", min_cmd_ts_ms=incoming_ts_ms))
            return

        if msg_type == "teleop.release":
            if parsed.get("estop") is True:
                policy_payload = {"estop": True, "estop_edge": True}
                if incoming_ts_ms is not None:
                    policy_payload["cmd_ts"] = incoming_ts_ms
                accepted = self.controller.apply_command(client.client_id, policy_payload, now_mono)
                if accepted:
                    self._last_pose_mono_s = None
                    await self.broadcast_state(
                        "observer_estop" if is_observer else "pilot_estop",
                        min_cmd_ts_ms=incoming_ts_ms,
                    )
                return

            policy_payload = {
                "estop": parsed.get("estop", False),
                "estop_release": parsed.get("estop_release", True),
                "vx": parsed.get("vx", 0.0),
                "vy": parsed.get("vy", 0.0),
                "yaw": parsed.get("yaw", 0.0),
                "posture": parsed.get("posture", "stand"),
            }
            for opt_key in ("cmd_ts", "mandate_id", "mandate_attested", "authorization_proof"):
                if opt_key in parsed:
                    policy_payload[opt_key] = parsed[opt_key]

            accepted = self.controller.apply_command(client.client_id, policy_payload, now_mono)
            if accepted:
                self._last_pose_mono_s = now_mono
                await self.broadcast_state("released", min_cmd_ts_ms=incoming_ts_ms)
            else:
                await self.broadcast_state("release_rejected", min_cmd_ts_ms=incoming_ts_ms)
            return

        if msg_type == "teleop.drive":
            accepted = self.controller.apply_command(client.client_id, parsed, now_mono)
            if accepted:
                if self.controller.estop_latched:
                    self._last_pose_mono_s = None
                    await self.broadcast_state(
                        "observer_estop" if is_observer else "pilot_estop",
                        min_cmd_ts_ms=incoming_ts_ms,
                    )
                else:
                    dt_s = 0.05 if self._last_pose_mono_s is None else max(0.0, now_mono - self._last_pose_mono_s)
                    self._last_pose_mono_s = now_mono
                    self.controller.step_sandbox_pose(dt_s)
                    await self.broadcast_state("drive", min_cmd_ts_ms=incoming_ts_ms)
            else:
                if is_observer:
                    await client.send_json(self.build_state_payload("drive_rejected", min_cmd_ts_ms=incoming_ts_ms))
                else:
                    await self.broadcast_state("drive_rejected", min_cmd_ts_ms=incoming_ts_ms)
            return

        # Legacy untyped TeleopWireCommand support
        if msg_type is None and "estop" in parsed:
            was_latched = self.controller.estop_latched
            accepted = self.controller.apply_command(client.client_id, parsed, now_mono)
            if accepted:
                if self.controller.estop_latched:
                    self._last_pose_mono_s = None
                    reason = "observer_estop" if is_observer else "pilot_estop"
                elif was_latched:
                    self._last_pose_mono_s = now_mono
                    reason = "released"
                else:
                    dt_s = 0.05 if self._last_pose_mono_s is None else max(0.0, now_mono - self._last_pose_mono_s)
                    self._last_pose_mono_s = now_mono
                    self.controller.step_sandbox_pose(dt_s)
                    reason = "drive"
                await self.broadcast_state(reason, min_cmd_ts_ms=incoming_ts_ms)
            else:
                if is_observer:
                    await client.send_json(self.build_state_payload("drive_rejected", min_cmd_ts_ms=incoming_ts_ms))
                else:
                    await self.broadcast_state("drive_rejected", min_cmd_ts_ms=incoming_ts_ms)
            return

        await client.send_json(self.build_state_payload("invalid_frame", min_cmd_ts_ms=incoming_ts_ms))


async def _serve_forever(host: str, port: int, controller: TeleopSafetyController) -> None:
    ws_server = TeleopWebSocketServer(host, port, controller)
    await ws_server.start()
    summary = {
        "status": "listening",
        "host": ws_server.host,
        "port": ws_server.port,
        "mode": controller.config.wire_mode,
        "robot_id": controller.config.robot_id,
        "estop_latched": controller.estop_latched,
    }
    print(json.dumps(summary), flush=True)

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except (NotImplementedError, RuntimeError):
                pass

    try:
        await stop_event.wait()
    finally:
        await ws_server.stop()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PACT Globe optional loopback teleop bridge")
    parser.add_argument("--host", default="127.0.0.1", help="Loopback bind host (must remain loopback)")
    parser.add_argument("--port", type=int, default=8765, help="Loopback WebSocket port (1-65535)")
    parser.add_argument("--mode", choices=("sandbox", "sim", "hardware"), default="sandbox", help="Target actuation mode")
    parser.add_argument("--robot-id", default="unitree-h1", help="Target robot identifier")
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
    parser.add_argument("--camera-url", default=None, help="Optional loopback camera stream URL")
    parser.add_argument("--check-only", action="store_true", help="Validate loopback config and exit 0")
    args = parser.parse_args(argv)

    if not is_loopback_host(args.host):
        print("Refusing non-loopback bind host", file=sys.stderr)
        return 2
    if not (1 <= args.port <= 65535):
        print("Refusing out-of-range port (must be 1-65535)", file=sys.stderr)
        return 2

    origins = tuple(args.allowed_origins) if args.allowed_origins else DEFAULT_ALLOWED_ORIGINS
    try:
        config = TeleopBridgeConfig(
            robot_id=args.robot_id,
            mode=args.mode,
            allowed_origins=origins,
            max_vx_mps=args.max_vx,
            geofence_radius_m=args.geofence_radius,
            expected_mandate_id=args.mandate_id,
            auth_token=args.auth_token,
            camera_url=args.camera_url,
        )
        controller = TeleopSafetyController(config)
    except ValueError as exc:
        print(f"Invalid loopback bridge configuration: {exc}", file=sys.stderr)
        return 2

    if args.check_only:
        summary = {
            "status": "ready",
            "host": args.host,
            "port": args.port,
            "mode": config.wire_mode,
            "robot_id": config.robot_id,
            "estop_latched": controller.estop_latched,
        }
        print(json.dumps(summary), flush=True)
        return 0

    try:
        asyncio.run(_serve_forever(args.host, args.port, controller))
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())

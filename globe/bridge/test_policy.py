"""Unit tests for the PACT Globe Python 3.12 loopback teleop bridge (REQ-PG-TELEOP-002..008)."""

from __future__ import annotations

from datetime import datetime, timezone
import asyncio
import base64
import hashlib
import json
import math
import os
import struct
import subprocess
import sys
import time
import unittest
from pathlib import Path

from policy import TeleopBridgeConfig, TeleopSafetyController, compute_hardware_mandate_payload_hash
from server import TeleopWebSocketServer, WS_GUID


def _make_proof(
    robot_id: str = "unitree-h1-01",
    asserted_at_s: float = 1_796_300_000.0,
    mandate_id: str = "mnd_hw_01",
    max_vx_mps: float = 0.3,
    geofence_radius_m: float = 50.0,
) -> dict[str, object]:
    iso = datetime.fromtimestamp(asserted_at_s, tz=timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "type": "fido2-assertion",
        "principal_id": "did:web:operator.example",
        "credential_id": "cred-hw-01",
        "challenge_nonce": "nonce-123456",
        "verifier_id": "did:web:bridge.example",
        "asserted_at": iso,
        "signature": "base64url-hw-sig",
        "alg": "webauthn-es256",
        "alg_version": "1",
        "payload_hash": compute_hardware_mandate_payload_hash(mandate_id, robot_id, max_vx_mps, geofence_radius_m),
        "scope": f"pact.apply.teleop:{robot_id}",
        "effect_class": "external-irreversible",
    }


class TeleopSafetyControllerTests(unittest.TestCase):
    def test_cswsh_origin_and_constant_time_token_lock(self) -> None:
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(
                robot_id="unitree-h1-01",
                mode="sim",
                allowed_origins=("https://globe.example.test",),
                auth_token="secret-loopback-tok",
            )
        )
        for bad_origin in (None, "", "null", "https://evil.example.test", "https://globe.example.test:443", "https://globe.example.test/"):
            self.assertEqual(ctrl.validate_origin_and_token(bad_origin, "secret-loopback-tok"), 1008)
        self.assertEqual(ctrl.validate_origin_and_token("https://globe.example.test", None), 1008)
        self.assertEqual(ctrl.validate_origin_and_token("https://globe.example.test", "wrong"), 1008)
        self.assertIsNone(ctrl.validate_origin_and_token("https://globe.example.test", "secret-loopback-tok"))

    def test_deadman_watchdog_300ms_and_nan_bool_rejection_without_extending_timer(self) -> None:
        emitted: list[tuple[float, float, float, str, bool]] = []
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(robot_id="unitree-h1-01", mode="sim", allowed_origins=("https://globe.example.test",)),
            on_command=lambda vx, vy, yaw, posture, estop: emitted.append((vx, vy, yaw, posture, estop)),
        )
        self.assertTrue(ctrl.estop_latched)
        # Release E-Stop at t=10.00s
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.2, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False, "estop_release": True, "cmd_ts": 10000},
                10.00,
            )
        )
        self.assertFalse(ctrl.estop_latched)

        # Invalid NaN, Inf, and bool-as-float payloads fail closed at t=10.20s WITHOUT extending last_cmd_monotonic_s
        for bad_payload in (
            {"vx": math.nan, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False},
            {"vx": math.inf, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False},
            {"vx": True, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False},
        ):
            self.assertFalse(ctrl.apply_command("pilot-1", bad_payload, 10.20))
        self.assertEqual(ctrl.last_cmd_monotonic_s, 10.00)

        # At t=10.25s (< 300ms) watchdog has not triggered
        self.assertFalse(ctrl.check_watchdog(10.25))
        # At t=10.35s (>= 300ms) watchdog zeroes actuators and fires on_command immediately
        self.assertTrue(ctrl.check_watchdog(10.35))
        eff = ctrl.effective_cmd(10.35)
        self.assertEqual((eff.vx, eff.vy, eff.yaw, eff.posture, eff.estop), (0.0, 0.0, 0.0, "stand", True))
        self.assertEqual(emitted[-1], (0.0, 0.0, 0.0, "stand", True))

    def test_observer_estop_edge_and_explicit_release_edge(self) -> None:
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(robot_id="unitree-h1-01", mode="sim", allowed_origins=("https://globe.example.test",))
        )
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.15, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False, "estop_release": True, "cmd_ts": 100},
                1.0,
            )
        )
        # Observer cannot drive
        self.assertFalse(
            ctrl.apply_command(
                "observer-2",
                {"vx": 0.25, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False, "cmd_ts": 101},
                1.05,
            )
        )
        # Observer CAN assert estop_edge=True
        self.assertTrue(
            ctrl.apply_command(
                "observer-2",
                {"vx": 0.0, "vy": 0.0, "yaw": 0.0, "posture": "stand", "estop": True, "estop_edge": True, "cmd_ts": 102},
                1.10,
            )
        )
        self.assertTrue(ctrl.estop_latched)
        # Routine 20 Hz pilot estop=False heartbeat without estop_release=True is rejected
        self.assertFalse(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.2, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False, "cmd_ts": 103},
                1.15,
            )
        )
        self.assertTrue(ctrl.estop_latched)
        # Contradictory estop=True + estop_release=True keeps E-Stop latched
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.0, "vy": 0.0, "yaw": 0.0, "posture": "stand", "estop": True, "estop_release": True, "cmd_ts": 104},
                1.20,
            )
        )
        self.assertTrue(ctrl.estop_latched)
        # Only explicit estop_release=True with estop=False unlatches
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.0, "vy": 0.0, "yaw": 0.0, "posture": "stand", "estop": False, "estop_release": True, "cmd_ts": 105},
                1.25,
            )
        )
        self.assertFalse(ctrl.estop_latched)

    def test_hardware_pact25_gate(self) -> None:
        wall = 1_796_300_000.0
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(
                robot_id="unitree-h1-01",
                mode="hardware",
                allowed_origins=("https://globe.example.test",),
                expected_mandate_id="mnd_hw_01",
            )
        )
        # Mandate boolean without §17.6 proof fails closed
        self.assertFalse(
            ctrl.apply_command(
                "pilot-1",
                {
                    "vx": 0.0,
                    "vy": 0.0,
                    "yaw": 0.0,
                    "posture": "stand",
                    "estop": False,
                    "estop_release": True,
                    "mandate_id": "mnd_hw_01",
                    "mandate_attested": True,
                },
                1.0,
                now_wall_s=wall,
            )
        )
        # Wrong mandate_id fails closed
        self.assertFalse(
            ctrl.apply_command(
                "pilot-1",
                {
                    "vx": 0.0,
                    "vy": 0.0,
                    "yaw": 0.0,
                    "posture": "stand",
                    "estop": False,
                    "estop_release": True,
                    "mandate_id": "mnd_wrong",
                    "mandate_attested": True,
                    "authorization_proof": _make_proof("unitree-h1-01", wall),
                },
                1.0,
                now_wall_s=wall,
            )
        )
        # Valid mandate + fresh external-irreversible §17.6 proof succeeds
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {
                    "vx": 0.1,
                    "vy": 0.0,
                    "yaw": 0.0,
                    "posture": "walk",
                    "estop": False,
                    "estop_release": True,
                    "mandate_id": "mnd_hw_01",
                    "mandate_attested": True,
                    "authorization_proof": _make_proof("unitree-h1-01", wall),
                },
                1.0,
                now_wall_s=wall,
            )
        )
        self.assertFalse(ctrl.estop_latched)

    def test_euclidean_speed_cap_and_lookahead_geofence_with_inward_recovery(self) -> None:
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(
                robot_id="unitree-h1-01",
                mode="sim",
                allowed_origins=("https://globe.example.test",),
                max_vx_mps=0.3,
                max_vy_ratio=0.45,
                geofence_radius_m=50.0,
            )
        )
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.3, "vy": 0.3, "yaw": 0.0, "posture": "walk", "estop": False, "estop_release": True},
                1.0,
            )
        )
        eff = ctrl.effective_cmd(1.05)
        self.assertLessEqual(math.hypot(eff.vx, eff.vy), 0.3 + 1e-9)
        self.assertLessEqual(abs(eff.vy), 0.135 + 1e-9)

        # At geofence boundary (x=50, y=0): outward vx=+0.25 clamps to 0, inward vx=-0.2 succeeds
        ctrl.set_position_m(50.0, 0.0)
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.25, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False},
                1.10,
            )
        )
        outward = ctrl.effective_cmd(1.12)
        self.assertEqual((outward.vx, outward.vy), (0.0, 0.0))

        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": -0.2, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False},
                1.15,
            )
        )
        inward = ctrl.effective_cmd(1.18)
        self.assertLess(inward.vx, 0.0)

    def test_cli_check_only_and_non_loopback_rejection(self) -> None:
        server_py = str(Path(__file__).resolve().parent / "server.py")
        bad = subprocess.run([sys.executable, "-B", server_py, "--host", "0.0.0.0", "--check-only"], capture_output=True, text=True)
        self.assertEqual(bad.returncode, 2)
        ok = subprocess.run([sys.executable, "-B", server_py, "--host", "127.0.0.1", "--port", "8765", "--check-only"], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0)
        parsed = json.loads(ok.stdout)
        self.assertEqual(parsed["status"], "ready")
        self.assertTrue(parsed["estop_latched"])

        # Bracketed IPv4, wildcard origin, and empty auth token rejected fail-closed with exit 2
        for bad_args in (
            ["--host", "[127.0.0.1]", "--check-only"],
            ["--host", "127.0.0.1", "--allowed-origin", "https://*", "--check-only"],
            ["--host", "127.0.0.1", "--auth-token", "", "--check-only"],
            ["--host", "127.0.0.1", "--robot-id", "  padded  ", "--check-only"],
        ):
            res = subprocess.run([sys.executable, "-B", server_py, *bad_args], capture_output=True, text=True)
            self.assertEqual(res.returncode, 2, f"Expected exit 2 for {bad_args}, got {res.returncode}")

    def test_regressions_watchdog_on_delayed_apply_non_ascii_lease_hijack_minimal_estop_and_strict_proof(self) -> None:
        wall = 1_796_300_000.0
        emitted: list[tuple[float, float, float, str, bool]] = []
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(
                robot_id="unitree-h1-01",
                mode="sim",
                allowed_origins=("https://globe.example.test",),
                auth_token="ascii-token",
            ),
            on_command=lambda vx, vy, yaw, posture, estop: emitted.append((vx, vy, yaw, posture, estop)),
        )

        # 1. Rejected/empty first frame must NOT hijack active_pilot_id
        self.assertFalse(ctrl.apply_command("attacker", {}, 1.0))
        self.assertIsNone(ctrl.active_pilot_id)

        # 2. Non-ASCII auth token returns 1008 instead of TypeError; Unicode digits/port-0 rejected
        self.assertEqual(ctrl.validate_origin_and_token("https://globe.example.test", "bad-\u00e9"), 1008)
        self.assertEqual(ctrl.validate_origin_and_token("https://\u0661\u0662\u0667.\u0660.\u0660.\u0661", "ascii-token"), 1008)
        self.assertEqual(ctrl.validate_origin_and_token("https://globe.example.test:0", "ascii-token"), 1008)

        # 3. Legitimate pilot acquires lease, drives, then >300ms silence -> delayed routine heartbeat latches E-Stop
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.2, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False, "estop_release": True},
                10.00,
            )
        )
        self.assertEqual(ctrl.active_pilot_id, "pilot-1")
        self.assertFalse(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.25, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False},
                10.50,
            )
        )
        self.assertTrue(ctrl.estop_latched)
        self.assertEqual(emitted[-1], (0.0, 0.0, 0.0, "stand", True))

        # 4. Re-release then send minimal emergency Spacebar packet {"estop": True, "estop_edge": True} without vx/posture
        self.assertTrue(
            ctrl.apply_command(
                "pilot-1",
                {"vx": 0.2, "vy": 0.0, "yaw": 0.0, "posture": "walk", "estop": False, "estop_release": True},
                10.60,
            )
        )
        self.assertFalse(ctrl.estop_latched)
        self.assertTrue(ctrl.apply_command("pilot-1", {"estop": True, "estop_edge": True}, 10.65))
        self.assertTrue(ctrl.estop_latched)

        # 5. Hardware proof rejects non-ASCII mandate_id cleanly, trailing-\n payload_hash, out-of-range biometric score, bad verifier_id, attestation_chain=None, and NaN now_wall_s
        hw = TeleopSafetyController(
            TeleopBridgeConfig(
                robot_id="unitree-h1-01",
                mode="hardware",
                allowed_origins=("https://globe.example.test",),
                expected_mandate_id="mnd_hw_01",
            )
        )
        base_proof = _make_proof("unitree-h1-01", wall)
        bad_hw_cases: list[tuple[dict[str, object], float]] = [
            ({"mandate_id": "mnd_\u00e9", "mandate_attested": True, "authorization_proof": base_proof}, wall),
            ({"mandate_id": "mnd_hw_01", "mandate_attested": True, "authorization_proof": {**base_proof, "payload_hash": "B" * 43 + "\n"}}, wall),
            ({"mandate_id": "mnd_hw_01", "mandate_attested": True, "authorization_proof": {**base_proof, "principal_id": "did:web:   "}}, wall),
            ({"mandate_id": "mnd_hw_01", "mandate_attested": True, "authorization_proof": {**base_proof, "verifier_signed_nonce": True, "verifier_id": "not-a-did"}}, wall),
            ({"mandate_id": "mnd_hw_01", "mandate_attested": True, "authorization_proof": {**base_proof, "attestation_chain": None}}, wall),
            (
                {
                    "mandate_id": "mnd_hw_01",
                    "mandate_attested": True,
                    "authorization_proof": {
                        **base_proof,
                        "type": "voice-biometric",
                        "alg": "resemblyzer-v1",
                        "utterance_hash": "hash123",
                        "match": {"score": -1.0, "threshold": -2.0},
                    },
                },
                wall,
            ),
            ({"mandate_id": "mnd_hw_01", "mandate_attested": True, "authorization_proof": {**base_proof, "payload_hash": "B" * 43}}, wall),
            ({"mandate_id": "mnd_hw_01", "mandate_attested": True, "authorization_proof": base_proof}, math.nan),
        ]
        for extra, wall_ts in bad_hw_cases:
            payload = {"vx": 0.0, "vy": 0.0, "yaw": 0.0, "posture": "stand", "estop": False, "estop_release": True, **extra}
            self.assertFalse(hw.apply_command("pilot-1", payload, 1.0, now_wall_s=wall_ts))
            self.assertTrue(hw.estop_latched)


class _RawWsClient:
    """Minimal stdlib RFC 6455 WebSocket test client for real loopback TCP integration tests."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.reader = reader
        self.writer = writer

    @classmethod
    async def connect(
        cls,
        host: str,
        port: int,
        origin: str | None = "http://127.0.0.1:8080",
        path: str = "/",
        bearer_token: str | None = None,
    ) -> _RawWsClient:
        reader, writer = await asyncio.open_connection(host, port)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req_lines = [
            f"GET {path} HTTP/1.1",
            f"Host: {host}:{port}",
            "Upgrade: websocket",
            "Connection: Upgrade",
            f"Sec-WebSocket-Key: {key}",
            "Sec-WebSocket-Version: 13",
        ]
        if origin is not None:
            req_lines.append(f"Origin: {origin}")
        if bearer_token is not None:
            req_lines.append(f"Authorization: Bearer {bearer_token}")
        req_lines.extend(["", ""])
        writer.write("\r\n".join(req_lines).encode("ascii"))
        await writer.drain()

        raw_resp = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=2.0)
        resp_text = raw_resp.decode("iso-8859-1")
        expected_accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode("ascii")).digest()).decode("ascii")
        if "101 Switching Protocols" not in resp_text or f"Sec-WebSocket-Accept: {expected_accept}" not in resp_text:
            writer.close()
            await writer.wait_closed()
            raise RuntimeError(f"Unexpected WS handshake response: {resp_text!r}")
        return cls(reader, writer)

    async def send_json(self, obj: dict[str, object]) -> None:
        payload = json.dumps(obj).encode("utf-8")
        mask = os.urandom(4)
        header = bytearray([0x81])
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self.writer.write(bytes(header) + mask + masked)
        await self.writer.drain()

    async def recv_frame(self, timeout: float = 2.0) -> tuple[int, bytes]:
        head = await asyncio.wait_for(self.reader.readexactly(2), timeout=timeout)
        opcode = head[0] & 0x0F
        length = head[1] & 0x7F
        if length == 126:
            length = struct.unpack("!H", await asyncio.wait_for(self.reader.readexactly(2), timeout=timeout))[0]
        elif length == 127:
            length = struct.unpack("!Q", await asyncio.wait_for(self.reader.readexactly(8), timeout=timeout))[0]
        payload = await asyncio.wait_for(self.reader.readexactly(length), timeout=timeout) if length else b""
        return (opcode, payload)

    async def recv_json(self, timeout: float = 2.0) -> dict[str, object]:
        opcode, payload = await self.recv_frame(timeout=timeout)
        if opcode != 0x1:
            raise AssertionError(f"Expected text frame (0x1), got opcode 0x{opcode:x} payload={payload!r}")
        return json.loads(payload.decode("utf-8"))

    async def send_close(self, code: int = 1000, reason: str = "") -> None:
        payload = struct.pack("!H", code) + reason.encode("utf-8")[:123]
        mask = os.urandom(4)
        header = bytearray([0x88, 0x80 | len(payload)])
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self.writer.write(bytes(header) + mask + masked)
        await self.writer.drain()

    async def close(self) -> None:
        try:
            self.writer.close()
            await self.writer.wait_closed()
        except OSError:
            pass


class LiveWebSocketBridgeTests(unittest.IsolatedAsyncioTestCase):
    async def test_live_connect_prerelease_release_drive_limits_and_300ms_deadman(self) -> None:
        emitted: list[tuple[float, float, float, str, bool]] = []
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(
                robot_id="unitree-h1",
                mode="sandbox",
                allowed_origins=("http://127.0.0.1:8080",),
                max_vx_mps=0.3,
                geofence_radius_m=50.0,
            ),
            on_command=lambda vx, vy, yaw, posture, estop: emitted.append((vx, vy, yaw, posture, estop)),
        )
        srv = TeleopWebSocketServer("127.0.0.1", 0, ctrl)
        await srv.start()
        try:
            pilot = await _RawWsClient.connect("127.0.0.1", srv.port, origin="http://127.0.0.1:8080")
            try:
                # 1. Immediate connect teleop.state boots E-Stop latched
                init_state = await pilot.recv_json()
                self.assertEqual(init_state["type"], "teleop.state")
                self.assertTrue(init_state["estop"])
                self.assertEqual(init_state["mode"], "sandbox")
                self.assertEqual(init_state["robot_id"], "unitree-h1")
                self.assertEqual(init_state["deadman_ms"], 300)
                self.assertEqual(init_state["reason"], "connected")
                self.assertIsInstance(init_state["cmd_ts"], int)
                self.assertIsInstance(init_state["lat"], float)
                self.assertIsInstance(init_state["lon"], float)

                # 2. Pre-release drive fails closed (stays E-Stop latched)
                now_ms = int(time.time() * 1000)
                await pilot.send_json(
                    {"type": "teleop.drive", "estop": False, "vx": 0.2, "vy": 0.0, "yaw": 0.0, "posture": "walk", "cmd_ts": now_ms}
                )
                pre_drive_state = await pilot.recv_json()
                self.assertTrue(pre_drive_state["estop"])
                self.assertEqual(pre_drive_state["reason"], "drive_rejected")
                self.assertEqual(pre_drive_state["vx"], 0.0)

                # 3. Explicit teleop.release unlatches E-Stop
                rel_ts = int(time.time() * 1000) + 1
                await pilot.send_json(
                    {
                        "type": "teleop.release",
                        "estop": False,
                        "estop_release": True,
                        "vx": 0.0,
                        "vy": 0.0,
                        "yaw": 0.0,
                        "posture": "stand",
                        "cmd_ts": rel_ts,
                    }
                )
                released = await pilot.recv_json()
                self.assertFalse(released["estop"])
                self.assertEqual(released["reason"], "released")
                self.assertGreaterEqual(int(released["cmd_ts"]), rel_ts)

                # 4. Drive heartbeat accepted with Euclidean speed cap
                await pilot.send_json(
                    {
                        "type": "teleop.drive",
                        "estop": False,
                        "vx": 0.3,
                        "vy": 0.3,
                        "yaw": 0.1,
                        "posture": "walk",
                        "cmd_ts": rel_ts + 20,
                    }
                )
                driven = await pilot.recv_json()
                self.assertFalse(driven["estop"])
                self.assertEqual(driven["reason"], "drive")
                self.assertLessEqual(math.hypot(float(driven["vx"]), float(driven["vy"])), 0.3 + 1e-9)
                self.assertLessEqual(abs(float(driven["vy"])), 0.135 + 1e-9)

                # 5. Limits update clamps to CLI ceiling
                await pilot.send_json({"type": "teleop.limits", "max_vx_mps": 9.0, "geofence_radius_m": 25.0, "cmd_ts": rel_ts + 40})
                lim_state = await pilot.recv_json()
                self.assertEqual(lim_state["reason"], "limits_updated")
                self.assertEqual(lim_state["max_vx_mps"], 0.3)
                self.assertEqual(lim_state["geofence_radius_m"], 25.0)

                # 6. Stop sending heartbeats -> 300 ms deadman trips automatically without client input
                deadman_state = await pilot.recv_json(timeout=1.0)
                self.assertTrue(deadman_state["estop"])
                self.assertEqual(deadman_state["reason"], "deadman_timeout")
                self.assertEqual(deadman_state["vx"], 0.0)
                self.assertEqual(emitted[-1], (0.0, 0.0, 0.0, "stand", True))
            finally:
                await pilot.close()
        finally:
            await srv.stop()

    async def test_live_observer_estop_and_cswsh_origin_token_rejection(self) -> None:
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(
                robot_id="unitree-h1",
                mode="sandbox",
                allowed_origins=("http://127.0.0.1:8080",),
                auth_token="loopback-secret-42",
            )
        )
        srv = TeleopWebSocketServer("127.0.0.1", 0, ctrl)
        await srv.start()
        try:
            # 1. CSWSH rejections: bad origin, missing origin, null origin, wrong token, missing token -> immediate WS close 1008
            bad_cases = [
                ("https://evil.example", "/?token=loopback-secret-42", None),
                (None, "/?token=loopback-secret-42", None),
                ("null", "/?token=loopback-secret-42", None),
                ("http://127.0.0.1:8080", "/?token=wrong", None),
                ("http://127.0.0.1:8080", "/", None),
            ]
            for origin, path, bearer in bad_cases:
                bad_ws = await _RawWsClient.connect("127.0.0.1", srv.port, origin=origin, path=path, bearer_token=bearer)
                try:
                    opcode, payload = await bad_ws.recv_frame(timeout=1.0)
                    self.assertEqual(opcode, 0x8, f"Expected close frame for origin={origin!r} path={path!r}")
                    close_code = struct.unpack("!H", payload[:2])[0]
                    self.assertEqual(close_code, 1008)
                finally:
                    await bad_ws.close()

            # 2. Pilot connects via query ?token=, Observer connects via Authorization: Bearer header
            pilot = await _RawWsClient.connect("127.0.0.1", srv.port, origin="http://127.0.0.1:8080", path="/?token=loopback-secret-42")
            observer = await _RawWsClient.connect(
                "127.0.0.1",
                srv.port,
                origin="http://127.0.0.1:8080",
                path="/",
                bearer_token="loopback-secret-42",
            )
            try:
                _ = await pilot.recv_json()
                _ = await observer.recv_json()

                ts = int(time.time() * 1000)
                await pilot.send_json({"type": "teleop.release", "estop": False, "estop_release": True, "cmd_ts": ts})
                p_rel = await pilot.recv_json()
                o_rel = await observer.recv_json()
                self.assertFalse(p_rel["estop"])
                self.assertFalse(o_rel["estop"])

                # Observer drive rejected without unseating pilot
                await observer.send_json(
                    {"type": "teleop.drive", "estop": False, "vx": 0.2, "vy": 0.0, "yaw": 0.0, "posture": "walk", "cmd_ts": ts + 10}
                )
                o_rej = await observer.recv_json()
                self.assertEqual(o_rej["reason"], "drive_rejected")

                # Observer asserts emergency teleop.estop -> pilot immediately gets estop=True observer_estop!
                await observer.send_json({"type": "teleop.estop", "estop": True, "estop_edge": True, "cmd_ts": ts + 20})
                p_stop = await pilot.recv_json()
                o_stop = await observer.recv_json()
                self.assertTrue(p_stop["estop"])
                self.assertEqual(p_stop["reason"], "observer_estop")
                self.assertTrue(o_stop["estop"])
                self.assertEqual(o_stop["reason"], "observer_estop")
            finally:
                await observer.close()
                await pilot.close()
        finally:
            await srv.stop()

    async def test_cli_live_server_subprocess_binds_and_serves_ws(self) -> None:
        import socket

        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", 0))
            free_port = probe.getsockname()[1]

        server_py = str(Path(__file__).resolve().parent / "server.py")
        proc = await asyncio.create_subprocess_exec(
            sys.executable,
            "-B",
            server_py,
            "--host",
            "127.0.0.1",
            "--port",
            str(free_port),
            "--allowed-origin",
            "http://127.0.0.1:18090",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            assert proc.stdout is not None
            first_line = await asyncio.wait_for(proc.stdout.readline(), timeout=5.0)
            banner = json.loads(first_line.decode("utf-8"))
            self.assertEqual(banner["status"], "listening")
            self.assertEqual(banner["port"], free_port)
            self.assertEqual(banner["mode"], "sandbox")
            self.assertEqual(banner["robot_id"], "unitree-h1")
            self.assertTrue(banner["estop_latched"])

            ws = await _RawWsClient.connect("127.0.0.1", free_port, origin="http://127.0.0.1:18090")
            try:
                state = await ws.recv_json()
                self.assertEqual(state["type"], "teleop.state")
                self.assertTrue(state["estop"])
                self.assertEqual(state["robot_id"], "unitree-h1")
            finally:
                await ws.close()
        finally:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=3.0)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()

    async def test_client_initiated_close_echoes_exactly_one_close_frame(self) -> None:
        """PGB-008: client-initiated WS Close MUST elicit exactly one RFC 6455 Close frame before EOF."""
        ctrl = TeleopSafetyController(
            TeleopBridgeConfig(
                robot_id="unitree-h1",
                mode="sandbox",
                allowed_origins=("http://127.0.0.1:8080",),
            )
        )
        srv = TeleopWebSocketServer("127.0.0.1", 0, ctrl)
        await srv.start()
        try:
            client = await _RawWsClient.connect("127.0.0.1", srv.port, origin="http://127.0.0.1:8080")
            try:
                init_state = await client.recv_json()
                self.assertEqual(init_state["reason"], "connected")

                await client.send_close(1000, "client done")

                frames: list[tuple[int, bytes]] = []
                while True:
                    try:
                        frames.append(await client.recv_frame(timeout=1.0))
                    except (asyncio.IncompleteReadError, ConnectionError, OSError):
                        break

                close_frames = [frame for frame in frames if frame[0] == 0x8]
                self.assertEqual(len(close_frames), 1, f"Expected exactly 1 Close frame, got {frames!r}")
                self.assertEqual(len(frames), 1, f"Expected no extra frames after Close, got {frames!r}")
                close_code = struct.unpack("!H", close_frames[0][1][:2])[0]
                self.assertEqual(close_code, 1000)

                trailing = await asyncio.wait_for(client.reader.read(), timeout=1.0)
                self.assertEqual(trailing, b"")
            finally:
                await client.close()
        finally:
            await srv.stop()


if __name__ == "__main__":
    unittest.main()

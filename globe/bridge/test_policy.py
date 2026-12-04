"""Unit tests for the PACT Globe Python 3.12 loopback teleop bridge (REQ-PG-TELEOP-002..008)."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import math
import subprocess
import sys
import unittest
from pathlib import Path

from policy import TeleopBridgeConfig, TeleopSafetyController


def _make_proof(robot_id: str = "unitree-h1-01", asserted_at_s: float = 1_796_300_000.0) -> dict[str, object]:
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
        "payload_hash": "B" * 43,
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
            ({"mandate_id": "mnd_hw_01", "mandate_attested": True, "authorization_proof": base_proof}, math.nan),
        ]
        for extra, wall_ts in bad_hw_cases:
            payload = {"vx": 0.0, "vy": 0.0, "yaw": 0.0, "posture": "stand", "estop": False, "estop_release": True, **extra}
            self.assertFalse(hw.apply_command("pilot-1", payload, 1.0, now_wall_s=wall_ts))
            self.assertTrue(hw.estop_latched)


if __name__ == "__main__":
    unittest.main()

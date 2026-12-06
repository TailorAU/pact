"""
Clean-room PACT Globe loopback teleop safety policy controller (Stage 5, REQ-PG-TELEOP-002..008).

Enforces:
- CSWSH Origin allow-list & optional constant-time UTF-8 bearer token lock (WS code 1008).
- Single-pilot lease isolation (assigned strictly AFTER full validation; secondary observers may
  assert estop_edge=True only without seizing the pilot lease).
- Active pilot emergency estop=True always latches immediately even on minimal/corrupt frames.
- Strict finite numeric payload validation (rejecting NaN, Inf, and bool-as-int/float) without
  extending the dead-man watchdog timer.
- PACT v2.3 §25.7 hardware actuation gate requiring structural mandate + fresh RFC 3339 §17.6
  external-irreversible authorization_proof bound to robot_id (never a §19 Mandate alone).
- Explicit estop_release=True edge required to clear latched E-Stop (estop=True always wins).
- <= 300 ms deterministic monotonic dead-man watchdog checked inside both check_watchdog() and
  apply_command(), invoking on_command(0, 0, 0, "stand", True) immediately on expiry or regression.
- Lateral (max_vy_ratio * max_vx) + Euclidean hypot(vx, vy) <= max_vx velocity capping.
- Lookahead geofence clamping with inward recovery inside effective_cmd().
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import base64
import hashlib
import hmac
import ipaddress
import json
import math
import re
from typing import Any, Callable
from urllib.parse import urlsplit

MAX_DEADMAN_TIMEOUT_MS = 300
PACT25_CLOCK_SKEW_S = 300.0
LOOKAHEAD_DT_S = 0.25
SANDBOX_ORIGIN_LAT = -35.2809
SANDBOX_ORIGIN_LON = 149.13
EARTH_RADIUS_M = 6_371_000.0
VALID_POSTURES = frozenset({"stand", "walk", "damp"})
FIDO2_ALLOWED_ALGS = frozenset({"webauthn-es256", "webauthn-es384", "webauthn-eddsa"})

DID_RE = re.compile(r"\Adid:[a-z0-9]+:[^\s\x00-\x1f\x7f]+\Z", re.ASCII)
CUSTOM_TYPE_OR_ALG_RE = re.compile(r"\A[a-z0-9]+(?:\.[a-z0-9-]+)+\Z", re.ASCII)
BASE64URL_RE = re.compile(r"\A[A-Za-z0-9_-]+\Z", re.ASCII)
RFC3339_DATETIME_RE = re.compile(
    r"\A([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])[Tt]"
    r"([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9])(?:\.([0-9]{1,9}))?"
    r"(?:[Zz]|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])\Z",
    re.ASCII,
)
FORBIDDEN_ORIGIN_CHARS_RE = re.compile(r"[\x00-\x1f\x7f\s;,*'\\]")
DNS_LABEL_RE = re.compile(r"\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z", re.ASCII)
ALL_DIGITS_RE = re.compile(r"\A[0-9]+\Z", re.ASCII)
IPV4_RE = re.compile(r"\A[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\Z", re.ASCII)
PORT_RE = re.compile(r"\A[1-9][0-9]{0,4}\Z", re.ASCII)


def _is_strict_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _is_non_empty_trimmed(value: Any) -> bool:
    return isinstance(value, str) and len(value.strip()) > 0 and value == value.strip()


def _normalize_zero(val: float) -> float:
    return 0.0 if val == 0.0 else val


def _canonicalize_jcs_value(value: Any) -> str:
    """Minimal deterministic RFC 8785 (JCS) canonical JSON serializer for hardware mandate payloads."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("RFC 8785 JCS forbids non-finite numbers")
        if value == 0.0:
            return "0"
        if value.is_integer() and abs(value) < 1e21:
            return str(int(value))
        return json.dumps(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(_canonicalize_jcs_value(item) for item in value) + "]"
    if isinstance(value, dict):
        items = sorted(value.items(), key=lambda kv: [ord(ch) for ch in str(kv[0])])
        return "{" + ",".join(f"{json.dumps(str(k), ensure_ascii=False)}:{_canonicalize_jcs_value(v)}" for k, v in items) + "}"
    raise TypeError(f"Unsupported JCS type: {type(value).__name__}")


def compute_hardware_mandate_payload_hash(
    mandate_id: str,
    robot_id: str,
    max_vx_mps: float,
    geofence_radius_m: float,
) -> str:
    """Computes RFC 8785 JCS SHA-256 base64url (no padding) digest for PACT v2.3 §25.7 hardware actuation."""
    canonical = _canonicalize_jcs_value(
        {
            "geofence_radius_m": float(geofence_radius_m),
            "mandate_id": mandate_id,
            "max_vx_mps": float(max_vx_mps),
            "robot_id": robot_id,
        }
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _is_valid_canonical_hostname(host: str) -> bool:
    if not host or len(host) > 253 or host.startswith(".") or host.endswith(".") or ".." in host:
        return False
    if host.startswith("[") or host.endswith("]"):
        if not (host.startswith("[") and host.endswith("]") and len(host) <= 45):
            return False
        inner = host[1:-1]
        try:
            addr = ipaddress.IPv6Address(inner)
        except ValueError:
            return False
        return str(addr) == inner
    if IPV4_RE.match(host):
        parts = host.split(".")
        return all((p == "0" or (p.isascii() and p.isdigit() and not p.startswith("0"))) and 0 <= int(p) <= 255 for p in parts)
    labels = host.split(".")
    if ALL_DIGITS_RE.match(labels[-1]):
        return False
    return all(bool(DNS_LABEL_RE.match(label)) for label in labels)


def _parse_strict_origin(origin: Any, require_exact_serialization: bool) -> str | None:
    if not isinstance(origin, str) or not origin or FORBIDDEN_ORIGIN_CHARS_RE.search(origin):
        return None
    if origin.lower() == "null":
        return None
    if "://" not in origin:
        return None
    scheme_sep = origin.index("://")
    rest = origin[scheme_sep + 3 :]
    if not rest or any(ch in rest for ch in ("/", "?", "#", "@")) or rest.endswith(":"):
        return None

    raw_port = ""
    if rest.startswith("["):
        close_idx = rest.find("]")
        if close_idx == -1:
            return None
        raw_host = rest[: close_idx + 1]
        tail = rest[close_idx + 1 :]
        if tail:
            if not tail.startswith(":"):
                return None
            raw_port = tail[1:]
    else:
        colon_idx = rest.find(":")
        if colon_idx == -1:
            raw_host = rest
        else:
            raw_host = rest[:colon_idx]
            raw_port = rest[colon_idx + 1 :]

    if not raw_host:
        return None
    if raw_port:
        if not PORT_RE.match(raw_port):
            return None
        port_num = int(raw_port)
        if not (1 <= port_num <= 65535):
            return None

    try:
        parsed = urlsplit(origin)
    except ValueError:
        return None
    if parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment:
        return None
    scheme = parsed.scheme.lower()
    host_lower = raw_host.lower()
    if not _is_valid_canonical_hostname(host_lower):
        return None
    allow_http_dev = scheme == "http" and host_lower in {"localhost", "127.0.0.1", "[::1]"}
    if scheme != "https" and not allow_http_dev:
        return None

    default_port = 443 if scheme == "https" else 80
    port_val = int(raw_port) if raw_port else None
    port_suffix = f":{port_val}" if port_val is not None and port_val != default_port else ""
    serialized = f"{scheme}://{host_lower}{port_suffix}"
    if require_exact_serialization and origin != serialized:
        return None
    return serialized


def _parse_strict_rfc3339_s(raw: Any) -> float | None:
    if not isinstance(raw, str) or not RFC3339_DATETIME_RE.match(raw):
        return None
    normalized = raw[:-1] + "+00:00" if raw[-1] in {"Z", "z"} else raw
    # Truncate sub-microsecond fractional digits (>6) cleanly for datetime.fromisoformat.
    dot_idx = normalized.find(".")
    if dot_idx != -1:
        tz_idx = max(normalized.find("+", dot_idx), normalized.find("-", dot_idx))
        frac = normalized[dot_idx + 1 : tz_idx]
        if len(frac) > 6:
            normalized = normalized[: dot_idx + 1] + frac[:6] + normalized[tz_idx:]
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return None
    return dt.astimezone(timezone.utc).timestamp()


@dataclass(frozen=True)
class TeleopBridgeConfig:
    robot_id: str
    mode: str  # "sandbox" | "sim" | "hardware"
    allowed_origins: tuple[str, ...]
    max_vx_mps: float = 0.3
    max_vy_ratio: float = 0.45
    geofence_radius_m: float = 50.0
    deadman_timeout_ms: int = 300
    expected_mandate_id: str | None = None
    auth_token: str | None = None
    camera_url: str | None = None

    @property
    def wire_mode(self) -> str:
        return "hardware" if self.mode == "hardware" else "sandbox"


@dataclass(frozen=True)
class EffectiveCommand:
    vx: float
    vy: float
    yaw: float
    posture: str
    estop: bool


OnCommandCallback = Callable[[float, float, float, str, bool], None]


class TeleopSafetyController:
    """Fail-closed loopback teleop policy controller implementing PACT v2.3 §25.7 & safety interlocks."""

    def __init__(
        self,
        config: TeleopBridgeConfig,
        on_command: OnCommandCallback | None = None,
    ) -> None:
        if not _is_non_empty_trimmed(config.robot_id):
            raise ValueError("robot_id must be a non-empty trimmed string")
        if config.mode not in {"sandbox", "sim", "hardware"}:
            raise ValueError("mode must be 'sandbox', 'sim', or 'hardware'")
        if not _is_strict_finite_number(config.max_vx_mps) or config.max_vx_mps <= 0:
            raise ValueError("max_vx_mps must be finite and > 0")
        if not _is_strict_finite_number(config.max_vy_ratio) or not (0.0 < config.max_vy_ratio <= 0.45):
            raise ValueError("max_vy_ratio must be in (0, 0.45]")
        if not _is_strict_finite_number(config.geofence_radius_m) or config.geofence_radius_m <= 0:
            raise ValueError("geofence_radius_m must be finite and > 0")
        if (
            not isinstance(config.deadman_timeout_ms, int)
            or isinstance(config.deadman_timeout_ms, bool)
            or config.deadman_timeout_ms <= 0
        ):
            raise ValueError("deadman_timeout_ms must be a positive integer")
        if config.expected_mandate_id is not None and not _is_non_empty_trimmed(config.expected_mandate_id):
            raise ValueError("expected_mandate_id must be non-empty and trimmed when provided")
        if config.auth_token is not None and not _is_non_empty_trimmed(config.auth_token):
            raise ValueError("auth_token must be non-empty and trimmed when provided")
        if not config.allowed_origins:
            raise ValueError("allowed_origins must contain at least one valid origin")

        parsed_origins: list[str] = []
        for raw_origin in config.allowed_origins:
            norm = _parse_strict_origin(raw_origin, False)
            if norm is None:
                raise ValueError(f"Invalid allowed origin: {raw_origin!r}")
            parsed_origins.append(norm)

        self.config = config
        self._on_command = on_command
        self._allowed_origins: frozenset[str] = frozenset(parsed_origins)
        self._deadman_timeout_s: float = min(MAX_DEADMAN_TIMEOUT_MS, config.deadman_timeout_ms) / 1000.0
        self.effective_max_vx_mps: float = float(config.max_vx_mps)
        self.effective_geofence_radius_m: float = float(config.geofence_radius_m)

        # Always boot E-Stop latched (REQ-PG-TELEOP-002).
        self.estop_latched: bool = True
        self.active_pilot_id: str | None = None
        self.last_cmd_monotonic_s: float | None = None
        self.last_cmd_ts: int | float | None = None
        self._watchdog_fired: bool = False
        self._vx: float = 0.0
        self._vy: float = 0.0
        self._yaw: float = 0.0
        self._posture: str = "stand"
        self.pos_x_m: float = 0.0
        self.pos_y_m: float = 0.0
        self.heading_rad: float = 0.0

    @property
    def deadman_ms(self) -> int:
        return min(MAX_DEADMAN_TIMEOUT_MS, self.config.deadman_timeout_ms)

    def current_geo_coords(self) -> tuple[float, float]:
        """Projects local (pos_x_m north, pos_y_m east) around the public sandbox origin."""
        delta_lat = (self.pos_x_m / EARTH_RADIUS_M) * (180.0 / math.pi)
        lat = max(-90.0, min(90.0, SANDBOX_ORIGIN_LAT + delta_lat))
        cos_lat = math.cos(math.radians(SANDBOX_ORIGIN_LAT))
        delta_lon = (self.pos_y_m / (EARTH_RADIUS_M * cos_lat)) * (180.0 / math.pi) if abs(cos_lat) > 1e-6 else 0.0
        lon = (((SANDBOX_ORIGIN_LON + delta_lon) + 180.0) % 360.0) - 180.0
        return (round(_normalize_zero(lat), 6), round(_normalize_zero(lon), 6))

    def step_sandbox_pose(self, dt_s: float) -> None:
        """Integrates bounded sandbox pose when active and unlatched (zero idle drift)."""
        if self.estop_latched or self.config.mode == "hardware":
            return
        if not _is_strict_finite_number(dt_s) or dt_s <= 0.0:
            return
        bounded_dt = min(float(dt_s), 0.25)
        vx, vy = self._clamp_kinematics_and_geofence(self._vx, self._vy)
        if vx == 0.0 and vy == 0.0 and self._yaw == 0.0:
            return
        self.heading_rad = (self.heading_rad + self._yaw * bounded_dt) % (2.0 * math.pi)
        next_x = self.pos_x_m + vx * bounded_dt
        next_y = self.pos_y_m + vy * bounded_dt
        fence = self.effective_geofence_radius_m
        dist = math.hypot(next_x, next_y)
        if dist > fence and dist > 0.0:
            scale = fence / dist
            next_x *= scale
            next_y *= scale
        self.pos_x_m = _normalize_zero(next_x)
        self.pos_y_m = _normalize_zero(next_y)

    def update_limits(self, client_id: str, max_vx_mps: Any, geofence_radius_m: Any) -> bool:
        """Tightens runtime speed/geofence caps up to CLI ceilings; latches E-Stop in hardware mode."""
        if not _is_non_empty_trimmed(client_id):
            return False
        if self.active_pilot_id is not None and client_id != self.active_pilot_id:
            return False
        next_vx = self.effective_max_vx_mps
        next_fence = self.effective_geofence_radius_m
        if max_vx_mps is not None:
            if not _is_strict_finite_number(max_vx_mps) or float(max_vx_mps) <= 0.0:
                return False
            next_vx = min(float(max_vx_mps), float(self.config.max_vx_mps))
        if geofence_radius_m is not None:
            if not _is_strict_finite_number(geofence_radius_m) or float(geofence_radius_m) <= 0.0:
                return False
            next_fence = min(float(geofence_radius_m), float(self.config.geofence_radius_m))
        self.effective_max_vx_mps = next_vx
        self.effective_geofence_radius_m = next_fence
        if self.config.mode == "hardware":
            self._latch_estop_and_zero()
        return True

    def _emit_command(self, vx: float, vy: float, yaw: float, posture: str, estop: bool) -> None:
        if self._on_command is not None:
            self._on_command(vx, vy, yaw, posture, estop)

    def _latch_estop_and_zero(self) -> None:
        self.estop_latched = True
        self._vx = 0.0
        self._vy = 0.0
        self._yaw = 0.0
        self._posture = "stand"
        self._emit_command(0.0, 0.0, 0.0, "stand", True)

    def set_position_m(self, x_m: float, y_m: float) -> None:
        if _is_strict_finite_number(x_m) and _is_strict_finite_number(y_m):
            self.pos_x_m = float(x_m)
            self.pos_y_m = float(y_m)

    def release_pilot(self, client_id: str) -> None:
        if self.active_pilot_id == client_id:
            self.active_pilot_id = None
            self.last_cmd_monotonic_s = None
            self._watchdog_fired = False
            self._latch_estop_and_zero()

    def validate_origin_and_token(self, origin: str | None, token: str | None) -> int | None:
        """Returns None when Origin and optional token pass; returns WS close code 1008 fail-closed."""
        verified_origin = _parse_strict_origin(origin, True)
        if verified_origin is None or verified_origin not in self._allowed_origins:
            return 1008
        if self.config.auth_token is not None:
            if not isinstance(token, str):
                return 1008
            if not hmac.compare_digest(token.encode("utf-8"), self.config.auth_token.encode("utf-8")):
                return 1008
        return None

    def _validate_hardware_authorization(self, payload: dict[str, Any], now_wall_s: float) -> bool:
        mandate_id = payload.get("mandate_id")
        mandate_attested = payload.get("mandate_attested")
        proof = payload.get("authorization_proof")
        if not _is_non_empty_trimmed(mandate_id):
            return False
        if mandate_attested is not True:
            return False
        if self.config.expected_mandate_id is not None:
            if not hmac.compare_digest(mandate_id.encode("utf-8"), self.config.expected_mandate_id.encode("utf-8")):
                return False
        if not isinstance(proof, dict):
            return False

        proof_type = proof.get("type")
        principal_id = proof.get("principal_id")
        credential_id = proof.get("credential_id")
        challenge_nonce = proof.get("challenge_nonce")
        has_verifier_id = "verifier_id" in proof
        verifier_id = proof.get("verifier_id")
        has_verifier_signed = "verifier_signed_nonce" in proof
        verifier_signed_nonce = proof.get("verifier_signed_nonce")
        signature = proof.get("signature")
        alg = proof.get("alg")
        alg_version = proof.get("alg_version")
        payload_hash = proof.get("payload_hash")
        scope = proof.get("scope")
        effect_class = proof.get("effect_class")

        if not isinstance(proof_type, str) or (
            proof_type not in {"fido2-assertion", "voice-biometric"}
            and not CUSTOM_TYPE_OR_ALG_RE.match(proof_type)
        ):
            return False
        if not isinstance(principal_id, str) or not DID_RE.match(principal_id):
            return False
        for req_str in (credential_id, challenge_nonce, signature, alg_version):
            if not _is_non_empty_trimmed(req_str):
                return False
        if len(credential_id) > 256:
            return False

        if has_verifier_id and (not isinstance(verifier_id, str) or not DID_RE.match(verifier_id)):
            return False
        if has_verifier_signed and not isinstance(verifier_signed_nonce, bool):
            return False
        has_verifier = verifier_signed_nonce is True or has_verifier_id
        if not has_verifier:
            return False

        if proof_type == "fido2-assertion":
            if alg not in FIDO2_ALLOWED_ALGS:
                return False
        elif proof_type == "voice-biometric":
            utterance_hash = proof.get("utterance_hash")
            match = proof.get("match")
            if alg != "resemblyzer-v1" or not _is_non_empty_trimmed(utterance_hash):
                return False
            if not isinstance(match, dict):
                return False
            match_alg = match.get("alg")
            match_alg_version = match.get("alg_version")
            score = match.get("score")
            threshold = match.get("threshold")
            if (
                not _is_non_empty_trimmed(match_alg)
                or not _is_non_empty_trimmed(match_alg_version)
                or not (_is_strict_finite_number(score) and _is_strict_finite_number(threshold))
            ):
                return False
            score_f = float(score)
            threshold_f = float(threshold)
            if not (0.0 <= score_f <= 1.0 and 0.0 <= threshold_f <= 1.0 and score_f >= threshold_f):
                return False
        else:
            if not isinstance(alg, str) or not CUSTOM_TYPE_OR_ALG_RE.match(alg):
                return False

        if "attestation_chain" in proof:
            chain = proof.get("attestation_chain")
            if not isinstance(chain, list) or len(chain) > 0:
                return False

        asserted_at_s = _parse_strict_rfc3339_s(proof.get("asserted_at"))
        if asserted_at_s is None or abs(now_wall_s - asserted_at_s) > PACT25_CLOCK_SKEW_S:
            return False

        if effect_class != "external-irreversible":
            return False
        if not isinstance(payload_hash, str) or len(payload_hash) < 43 or not BASE64URL_RE.match(payload_hash):
            return False
        expected_hash = compute_hardware_mandate_payload_hash(
            mandate_id=mandate_id,
            robot_id=self.config.robot_id,
            max_vx_mps=self.effective_max_vx_mps,
            geofence_radius_m=self.effective_geofence_radius_m,
        )
        if not hmac.compare_digest(payload_hash.encode("ascii"), expected_hash.encode("ascii")):
            return False
        if scope != f"pact.apply.teleop:{self.config.robot_id}":
            return False

        return True

    def _clamp_kinematics_and_geofence(self, raw_vx: float, raw_vy: float) -> tuple[float, float]:
        max_vx = float(self.effective_max_vx_mps)
        max_vy = max_vx * float(self.config.max_vy_ratio)
        vx = max(-max_vx, min(max_vx, raw_vx))
        vy = max(-max_vy, min(max_vy, raw_vy))
        speed = math.hypot(vx, vy)
        if speed > max_vx and speed > 0.0:
            scale = max_vx / speed
            vx *= scale
            vy *= scale

        curr_dist = math.hypot(self.pos_x_m, self.pos_y_m)
        next_x = self.pos_x_m + vx * LOOKAHEAD_DT_S
        next_y = self.pos_y_m + vy * LOOKAHEAD_DT_S
        next_dist = math.hypot(next_x, next_y)
        fence = float(self.effective_geofence_radius_m)

        # Block outward geofence violations while allowing inward recovery (next_dist <= curr_dist).
        if next_dist > fence and next_dist >= curr_dist:
            return (0.0, 0.0)

        return (_normalize_zero(vx), _normalize_zero(vy))

    def apply_command(
        self,
        client_id: str,
        payload: dict[str, Any],
        now_monotonic_s: float,
        now_wall_s: float | None = None,
    ) -> bool:
        if not _is_non_empty_trimmed(client_id):
            return False
        if not isinstance(payload, dict):
            return False
        if not _is_strict_finite_number(now_monotonic_s):
            self._latch_estop_and_zero()
            return False
        now_mono = float(now_monotonic_s)

        # Clock regression fails closed immediately (REQ-PG-TELEOP-004).
        if self.last_cmd_monotonic_s is not None and now_mono < self.last_cmd_monotonic_s:
            self._latch_estop_and_zero()
            return False

        # Enforce <= 300 ms dead-man cutoff BEFORE processing any delayed frame (REQ-PG-TELEOP-004/006).
        if not self.estop_latched and self.check_watchdog(now_mono):
            return False

        estop = payload.get("estop")
        estop_edge = payload.get("estop_edge")
        cmd_ts = payload.get("cmd_ts")

        # Secondary observers may ONLY assert estop=True & estop_edge=True (never drive or seize lease).
        if self.active_pilot_id is not None and client_id != self.active_pilot_id:
            if estop is True and estop_edge is True:
                if _is_strict_finite_number(cmd_ts):
                    self.last_cmd_ts = cmd_ts
                self._latch_estop_and_zero()
                return True
            return False

        # Emergency estop=True unconditionally latches BEFORE velocity/posture validation (never fails open).
        if estop is True:
            if _is_strict_finite_number(cmd_ts):
                self.last_cmd_ts = cmd_ts
            if self.active_pilot_id == client_id:
                self.last_cmd_monotonic_s = now_mono
                self._watchdog_fired = False
            self._latch_estop_and_zero()
            return True

        if estop is not False:
            return False

        vx_raw = payload.get("vx")
        vy_raw = payload.get("vy")
        yaw_raw = payload.get("yaw")
        posture = payload.get("posture")

        if (
            not _is_strict_finite_number(vx_raw)
            or not _is_strict_finite_number(vy_raw)
            or not _is_strict_finite_number(yaw_raw)
            or not isinstance(posture, str)
            or posture not in VALID_POSTURES
        ):
            # Reject invalid/NaN/bool payloads WITHOUT extending last_cmd_monotonic_s or seizing lease.
            return False
        if cmd_ts is not None and not _is_strict_finite_number(cmd_ts):
            return False

        # Hardware mode enforces PACT v2.3 §25.7 gate before clearing E-Stop or accepting drive commands.
        if self.config.mode == "hardware":
            if now_wall_s is not None:
                if not _is_strict_finite_number(now_wall_s):
                    self._latch_estop_and_zero()
                    return False
                wall_s = float(now_wall_s)
            else:
                wall_s = datetime.now(timezone.utc).timestamp()
            if not self._validate_hardware_authorization(payload, wall_s):
                self._latch_estop_and_zero()
                return False

        # Explicit estop_release=True edge required to clear latched E-Stop (REQ-PG-TELEOP-006).
        if self.estop_latched:
            if payload.get("estop_release") is not True:
                return False
            self.estop_latched = False

        # Bind active pilot lease strictly AFTER full payload, auth, and release validation succeed.
        if self.active_pilot_id is None:
            self.active_pilot_id = client_id

        vx, vy = self._clamp_kinematics_and_geofence(float(vx_raw), float(vy_raw))
        yaw = _normalize_zero(max(-1.0, min(1.0, float(yaw_raw))))

        self._vx = vx
        self._vy = vy
        self._yaw = yaw
        self._posture = posture
        self.last_cmd_monotonic_s = now_mono
        if cmd_ts is not None:
            self.last_cmd_ts = cmd_ts
        self._watchdog_fired = False
        self._emit_command(vx, vy, yaw, posture, False)
        return True

    def check_watchdog(self, now_monotonic_s: float) -> bool:
        """Triggers <= 300ms dead-man actuator zero callback immediately on heartbeat timeout."""
        if not _is_strict_finite_number(now_monotonic_s):
            self._latch_estop_and_zero()
            return True
        if self.last_cmd_monotonic_s is None:
            return False
        elapsed_s = float(now_monotonic_s) - self.last_cmd_monotonic_s
        if elapsed_s < 0.0 or elapsed_s >= self._deadman_timeout_s:
            if not self._watchdog_fired:
                self._watchdog_fired = True
                self._latch_estop_and_zero()
            return True
        return False

    def effective_cmd(self, now_monotonic_s: float) -> EffectiveCommand:
        timed_out = self.check_watchdog(now_monotonic_s)
        if timed_out or self.estop_latched:
            return EffectiveCommand(0.0, 0.0, 0.0, "stand", True)
        vx, vy = self._clamp_kinematics_and_geofence(self._vx, self._vy)
        return EffectiveCommand(vx, vy, self._yaw, self._posture, False)

/**
 * Zero-dependency reference verifier and Mediator for the optional PACT v2.3
 * Delegated Impact Assessment profile (draft, RFC #133, direction 1A/2A/3A/4A).
 *
 * Demonstrates:
 * - Real Node.js `node:crypto` Ed25519 signing and verification over RFC 8785 (JCS)
 * - Separate Outbound Dispatch Check vs Inbound Return Check
 * - Per-dimension Impact Quantum enforcement across all 5 requester-visible surfaces:
 *   (1) API aggregate answer, (2) §13.7 real-time events, (3) A.1 error metadata,
 *   (4) requester-visible logs, and (5) requester-visible exports
 * - Single- and cross-Mediator HMAC `cycle_trail` + bounded `remaining_hops` + deduplication
 * - Case F hard fail-closed prohibition on `verification_level: "structural"` clearance
 * - Case H Authorised Exception / Retained Revision (`applicable_revision` never changed)
 * - Fail-closed 366-day (`31,622,400 s`) maximum validity horizon enforcement
 */

import { createHmac, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { canonicalReceiptPayload } from './canonical-jcs.mjs';

export const PROFILE_ID = 'pact.mediated.impact-assessment/v0.1';
export const MAX_EXPIRY_HORIZON_DAYS = 366;
export const MAX_EXPIRY_HORIZON_MS = MAX_EXPIRY_HORIZON_DAYS * 86_400_000; // 31,622,400,000 ms (31,622,400 s)

export const ALLOWED_ALGS = Object.freeze({
  EdDSA: new Set(['ed25519-jcs-v1']),
  ES256: new Set(['es256-jcs-v1']),
  ES384: new Set(['es384-jcs-v1']),
});

const QUANTUM_RANK = Object.freeze({
  verdict: { withheld: 0, verdict_only: 1 },
  likelihood: { withheld: 0, band: 1, exact: 2 },
  severity: { withheld: 0, rating: 1 },
  cost: { withheld: 0, band: 1, exact: 2 },
  schedule: { withheld: 0, band: 1, exact: 2 },
  evidence: { withheld: 0, summary_ref: 1, full: 2 },
  exception: { withheld: 0, revision_only: 1, revision_and_review_date: 2 },
});

const CANONICAL_DIGEST_RE = /^(sha256:[0-9a-f]{64}|sha384:[0-9a-f]{96}|sha3-256:[0-9a-f]{64})$/;
const IDENTIFIER_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const RFC3339_TIMESTAMP_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d+))?(?:[Zz]|([+-])([01]\d|2[0-3]):([0-5]\d))$/;

function parseRfc3339Ms(value) {
  if (typeof value !== 'string') return NaN;
  const match = RFC3339_TIMESTAMP_RE.exec(value);
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Guard against calendar overflow (e.g. 2026-02-30)
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return NaN;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Pure fail-closed validator for the profile's 366-day (`31,622,400 s`) maximum
 * validity horizon.
 *
 * Checks:
 * 1. Both `anchorIso` and `expiresIso` are present, valid RFC 3339 timestamps with Z or numeric offset.
 * 2. `expires_at` is strictly greater than `anchor` (`expiresMs > anchorMs`).
 * 3. `expiresMs - anchorMs <= maxHorizonMs` (default `MAX_EXPIRY_HORIZON_MS`, 366 days).
 * 4. If `opts.parentExpiresIso` is supplied, `expiresMs <= parentExpiresMs` (a receipt or
 *    aggregate MUST NOT outlive its governing request).
 */
export function validateExpiryHorizon(anchorIso, expiresIso, opts = {}) {
  const maxHorizonMs = opts.maxHorizonMs ?? MAX_EXPIRY_HORIZON_MS;
  const anchorMs = parseRfc3339Ms(anchorIso);
  const expiresMs = parseRfc3339Ms(expiresIso);

  if (!Number.isFinite(anchorMs) || !Number.isFinite(expiresMs)) {
    return {
      ok: false,
      error_code: 'impact.invalid_expiry',
      reason: !Number.isFinite(anchorMs) ? 'invalid_anchor_timestamp' : 'invalid_expires_at_timestamp',
      anchor_ms: anchorMs,
      expires_ms: expiresMs,
      horizon_ms: NaN,
    };
  }

  const horizonMs = expiresMs - anchorMs;
  if (horizonMs <= 0) {
    return {
      ok: false,
      error_code: 'impact.invalid_expiry',
      reason: 'expires_at_not_after_anchor',
      anchor_ms: anchorMs,
      expires_ms: expiresMs,
      horizon_ms: horizonMs,
    };
  }

  if (horizonMs > maxHorizonMs) {
    return {
      ok: false,
      error_code: 'impact.expiry_horizon_exceeded',
      reason: 'horizon_exceeds_366_days',
      anchor_ms: anchorMs,
      expires_ms: expiresMs,
      horizon_ms: horizonMs,
    };
  }

  if (opts.parentExpiresIso !== undefined && opts.parentExpiresIso !== null) {
    const parentExpiresMs = parseRfc3339Ms(opts.parentExpiresIso);
    if (!Number.isFinite(parentExpiresMs)) {
      return {
        ok: false,
        error_code: 'impact.invalid_expiry',
        reason: 'invalid_parent_expires_at_timestamp',
        anchor_ms: anchorMs,
        expires_ms: expiresMs,
        horizon_ms: horizonMs,
      };
    }
    if (expiresMs > parentExpiresMs) {
      return {
        ok: false,
        error_code: 'impact.expiry_horizon_exceeded',
        reason: 'exceeds_governing_request_expiry',
        anchor_ms: anchorMs,
        expires_ms: expiresMs,
        horizon_ms: horizonMs,
      };
    }
  }

  return {
    ok: true,
    error_code: null,
    reason: null,
    anchor_ms: anchorMs,
    expires_ms: expiresMs,
    horizon_ms: horizonMs,
  };
}

/**
 * Sign an unsigned receipt object with a TEST-ONLY Ed25519 JWK private key
 * over the RFC 8785 (JCS) canonical JSON encoding of all fields except `signature`.
 */
export function signReceiptEd25519(unsignedReceipt, privateJwk) {
  const payload = canonicalReceiptPayload(unsignedReceipt);
  const keyObj = createPrivateKey({ key: privateJwk, format: 'jwk' });
  const rawSig = cryptoSign(null, Buffer.from(payload, 'utf8'), keyObj);
  return {
    ...unsignedReceipt,
    signature: rawSig.toString('base64url'),
  };
}

/**
 * Verify a receipt's algorithm whitelist, key enrollment/revocation, and Ed25519
 * signature over RFC 8785 (JCS).
 *
 * Under Case F (3A), `mode: "structural"` ALWAYS fails closed for clearance and
 * returns `verification_level: "structural"` with `impact.signature_unverified`.
 */
export function verifyReceiptSignature(receipt, keyRegistry, options = {}) {
  const mode = options.mode ?? 'cryptographic';

  if (!receipt || typeof receipt !== 'object') {
    return { ok: false, verification_level: mode, error_code: 'impact.signature_unverified', reason: 'malformed_receipt' };
  }

  // Algorithm whitelist check (4A / §20.3)
  const allowedVersions = ALLOWED_ALGS[receipt.alg];
  if (!allowedVersions || !allowedVersions.has(receipt.alg_version)) {
    return { ok: false, verification_level: mode, error_code: 'impact.signature_unverified', reason: 'alg_disallowed' };
  }

  // Digest and identifier format checks
  if (!CANONICAL_DIGEST_RE.test(receipt.proposed_revision_digest ?? '')) {
    return { ok: false, verification_level: mode, error_code: 'impact.digest_mismatch', reason: 'invalid_digest_encoding' };
  }
  if (!IDENTIFIER_RE.test(receipt.receipt_id ?? '') || !IDENTIFIER_RE.test(receipt.request_id ?? '')) {
    return { ok: false, verification_level: mode, error_code: 'impact.signature_unverified', reason: 'invalid_identifier' };
  }

  // Key registry lookup (enrollment, ownership, revocation)
  const keyEntry = keyRegistry[receipt.signing_key_id];
  if (!keyEntry || keyEntry.status === 'unenrolled') {
    return { ok: false, verification_level: mode, error_code: 'impact.key_unenrolled', reason: 'signing_key_unenrolled' };
  }
  if (keyEntry.principal_did !== receipt.reviewer_authority?.principal_did) {
    return { ok: false, verification_level: mode, error_code: 'impact.key_unenrolled', reason: 'principal_key_mismatch' };
  }
  if (keyEntry.status === 'revoked') {
    return { ok: false, verification_level: mode, error_code: 'impact.key_revoked', reason: 'signing_key_revoked' };
  }

  // Case F (Direction 3A): Structural mode never verifies cryptographically and never clears.
  if (mode === 'structural') {
    return {
      ok: false,
      verification_level: 'structural',
      error_code: 'impact.signature_unverified',
      reason: 'structural_only_prohibited_for_clearance',
    };
  }

  if (receipt.alg !== 'EdDSA') {
    return { ok: false, verification_level: 'cryptographic', error_code: 'impact.signature_unverified', reason: 'unsupported_reference_alg' };
  }

  if (typeof receipt.signature !== 'string' || !/^[A-Za-z0-9_-]{16,1024}$/.test(receipt.signature)) {
    return { ok: false, verification_level: 'cryptographic', error_code: 'impact.signature_unverified', reason: 'invalid_signature_encoding' };
  }

  const payload = canonicalReceiptPayload(receipt);
  const pubKey = createPublicKey({ key: keyEntry.public_jwk, format: 'jwk' });
  const sigBytes = Buffer.from(receipt.signature, 'base64url');
  const verified = cryptoVerify(null, Buffer.from(payload, 'utf8'), pubKey, sigBytes);

  if (!verified) {
    return {
      ok: false,
      verification_level: 'cryptographic',
      error_code: 'impact.signature_unverified',
      reason: 'signature_verification_failed',
    };
  }

  return {
    ok: true,
    verification_level: 'cryptographic',
    error_code: null,
    reason: null,
  };
}

/**
 * Compute the stricter (minimum) ceiling across requested, applied, and policy quanta.
 */
export function computeEffectiveQuantum(requested, applied, policy) {
  const effective = {};
  for (const dim of Object.keys(QUANTUM_RANK)) {
    const table = QUANTUM_RANK[dim];
    const candidates = [requested?.[dim], applied?.[dim], policy?.[dim]].filter((v) => v !== undefined);
    let chosen = 'withheld';
    if (candidates.length > 0) {
      chosen = candidates.reduce((best, cur) => (table[cur] < table[best] ? cur : best));
    }
    effective[dim] = chosen;
  }
  return effective;
}

/**
 * Filter a single receipt's findings strictly down to the effective Impact Quantum.
 * Enforces internal tri-state (`unknown` / `withheld` / `zero`) and Case H
 * `changes_applicable_revision: false` invariant.
 */
export function applyImpactQuantum(verdict, rawFindings, effectiveQuantum, findingRef) {
  if (effectiveQuantum.verdict === 'withheld') {
    return {
      finding_ref: findingRef,
      verdict: 'unconfirmed',
    };
  }

  const out = {
    finding_ref: findingRef,
    verdict,
  };

  const f = rawFindings ?? {};

  // likelihood
  if (f.likelihood && effectiveQuantum.likelihood !== 'withheld') {
    if (effectiveQuantum.likelihood === 'exact' && typeof f.likelihood.probability === 'number') {
      out.likelihood = {
        probability: f.likelihood.probability,
        ...(f.likelihood.scale_version ? { scale_version: f.likelihood.scale_version } : {}),
      };
    } else if (typeof f.likelihood.band === 'string') {
      out.likelihood = {
        band: f.likelihood.band,
        ...(typeof f.likelihood.min_probability === 'number' ? { min_probability: f.likelihood.min_probability } : {}),
        ...(typeof f.likelihood.max_probability === 'number' ? { max_probability: f.likelihood.max_probability } : {}),
        ...(f.likelihood.scale_version ? { scale_version: f.likelihood.scale_version } : {}),
      };
    }
  }

  // severity
  if (f.severity && effectiveQuantum.severity === 'rating') {
    out.severity = {
      scale_version: f.severity.scale_version,
      ...(f.severity.cost_rating ? { cost_rating: f.severity.cost_rating } : {}),
      ...(f.severity.schedule_rating ? { schedule_rating: f.severity.schedule_rating } : {}),
    };
  }

  // cost
  if (f.cost && effectiveQuantum.cost !== 'withheld') {
    if (effectiveQuantum.cost === 'exact' && typeof f.cost.value === 'number') {
      out.cost = {
        currency: f.cost.currency,
        value: f.cost.value,
        baseline_date: f.cost.baseline_date,
      };
    } else if (typeof f.cost.min === 'number' && typeof f.cost.max === 'number') {
      out.cost = {
        currency: f.cost.currency,
        min: f.cost.min,
        max: f.cost.max,
        baseline_date: f.cost.baseline_date,
      };
    }
  }

  // schedule
  if (f.schedule && effectiveQuantum.schedule !== 'withheld') {
    if (effectiveQuantum.schedule === 'exact' && typeof f.schedule.value === 'number') {
      out.schedule = {
        unit: f.schedule.unit,
        value: f.schedule.value,
        baseline_date: f.schedule.baseline_date,
        ...(f.schedule.concurrency_note ? { concurrency_note: f.schedule.concurrency_note } : {}),
      };
    } else if (typeof f.schedule.min === 'number' && typeof f.schedule.max === 'number') {
      out.schedule = {
        unit: f.schedule.unit,
        min: f.schedule.min,
        max: f.schedule.max,
        baseline_date: f.schedule.baseline_date,
        ...(f.schedule.concurrency_note ? { concurrency_note: f.schedule.concurrency_note } : {}),
      };
    }
  }

  // evidence
  if (f.evidence && effectiveQuantum.evidence !== 'withheld') {
    if (effectiveQuantum.evidence === 'full' && f.evidence.level === 'full') {
      out.evidence = {
        level: 'full',
        digest: f.evidence.digest,
        content_type: f.evidence.content_type,
        payload: f.evidence.payload,
        ...(f.evidence.summary_ref ? { summary_ref: f.evidence.summary_ref } : {}),
      };
    } else if (f.evidence.summary_ref) {
      out.evidence = {
        level: 'summary_ref',
        summary_ref: f.evidence.summary_ref,
        digest: f.evidence.digest,
        ...(f.evidence.summary ? { summary: f.evidence.summary } : {}),
      };
    }
  }

  // exception (Authorised Exception / Retained Revision)
  if (f.exception && effectiveQuantum.exception !== 'withheld') {
    if (f.exception.changes_applicable_revision !== false) {
      throw new Error('Invariant violation: exception finding attempted to change applicable_revision');
    }
    const exc = {
      applicable_revision: f.exception.applicable_revision,
      changes_applicable_revision: false,
      ...(f.exception.exception_ref ? { exception_ref: f.exception.exception_ref } : {}),
    };
    if (effectiveQuantum.exception === 'revision_and_review_date' && f.exception.review_date) {
      exc.review_date = f.exception.review_date;
    }
    out.exception = exc;
  }

  return out;
}

/**
 * Check capability advertisement (Direction 1A, Case E1).
 */
export function checkPeerCapability(peerProfile) {
  const caps = peerProfile?.capabilities ?? {};
  if (caps.delegatedImpactAssessment === true && caps.mediatedCommunication === true) {
    return { supported: true, error_code: null };
  }
  return { supported: false, error_code: 'impact.profile_unsupported' };
}

/**
 * Independent Outbound Dispatch Check (Criterion 3).
 */
export function checkOutboundDispatch(policy, targetId, scopeRef) {
  const allowed = policy?.outboundAllowedTargets;
  if (!allowed) return { ok: true, error_code: null };
  const ok = allowed.includes(targetId) && (!policy.allowedScopes || policy.allowedScopes.includes(scopeRef));
  return ok ? { ok: true, error_code: null } : { ok: false, error_code: 'impact.dispatch_unauthorized' };
}

/**
 * Independent Inbound Return Check (Criterion 3).
 */
export function checkInboundReturn(policy, sourceId, scopeRef) {
  const allowed = policy?.inboundAllowedSources;
  if (!allowed) return { ok: true, error_code: null };
  const ok = allowed.includes(sourceId) && (!policy.allowedScopes || policy.allowedScopes.includes(scopeRef));
  return ok ? { ok: true, error_code: null } : { ok: false, error_code: 'impact.return_unauthorized' };
}

/**
 * Federated Mediator supporting per-root-request salted HMAC cycle detection
 * (Direction 2A) and duplicate referral coalescing (Case G1–G3).
 */
export class FederatedMediator {
  constructor(mediatorId, secretSeedByRoot = {}) {
    this.mediatorId = mediatorId;
    this.secrets = new Map(Object.entries(secretSeedByRoot));
    this.inFlightDedupe = new Map();
  }

  getRootSecret(rootRequestId) {
    if (!this.secrets.has(rootRequestId)) {
      // Deterministic derivation only when explicitly seeded; callers provide ephemeral secrets in production.
      this.secrets.set(rootRequestId, `${this.mediatorId}:${rootRequestId}:ephemeral-secret`);
    }
    return this.secrets.get(rootRequestId);
  }

  computeCycleToken(rootRequestId, reviewerRef, scopeRef) {
    const key = this.getRootSecret(rootRequestId);
    const mac = createHmac('sha256', key)
      .update(`${rootRequestId}|${reviewerRef}|${scopeRef}`)
      .digest('hex')
      .slice(0, 32);
    return `hmac_${this.mediatorId}_${mac}`;
  }

  /**
   * Plan a sub-delegation forward hop with expiry horizon validation, cycle
   * detection, hop cap, and duplicate suppression.
   */
  forwardSubRequest(request, targetReviewerRef, nextRequestId) {
    const horizonCheck = validateExpiryHorizon(request?.issued_at, request?.expires_at);
    if (!horizonCheck.ok) {
      return {
        action: 'blocked',
        error_code: horizonCheck.error_code,
        requester_error: {
          code: horizonCheck.error_code,
          description:
            horizonCheck.error_code === 'impact.expiry_horizon_exceeded'
              ? 'Request validity horizon exceeds the 366-day fail-closed maximum.'
              : 'Request carries a missing, unparseable, or non-forward expiry timestamp.',
          metadata: { request_id: request?.request_id ?? 'unknown' },
        },
      };
    }

    if (!request.sub_delegation?.permitted) {
      return {
        action: 'blocked',
        error_code: 'impact.hop_limit_exceeded',
        requester_error: {
          code: 'impact.hop_limit_exceeded',
          description: 'Sub-delegation is not permitted for this request.',
          metadata: { request_id: request.request_id },
        },
      };
    }

    if (request.sub_delegation.remaining_hops <= 0) {
      return {
        action: 'blocked',
        error_code: 'impact.hop_limit_exceeded',
        requester_error: {
          code: 'impact.hop_limit_exceeded',
          description: 'Sub-delegation hop budget exhausted; branch remains unconfirmed.',
          metadata: { request_id: request.request_id },
        },
      };
    }

    const token = this.computeCycleToken(
      request.root_request_id,
      targetReviewerRef,
      request.opaque_scope_ref,
    );

    // G1 & G2: Cycle check against cycle_trail (works both within M1 and when returning from M2 -> M1)
    if (request.sub_delegation.cycle_trail.includes(token)) {
      return {
        action: 'cycle_detected',
        error_code: 'impact.cycle_detected',
        requester_error: {
          code: 'impact.cycle_detected',
          description: 'Circular impact referral detected; branch kept unconfirmed.',
          metadata: {
            request_id: request.root_request_id,
            opaque_scope_ref: request.opaque_scope_ref,
          },
        },
      };
    }

    // G3: Duplicate suppression on (root_request_id, targetReviewerRef, opaque_scope_ref)
    const dedupeKey = `${request.root_request_id}|${targetReviewerRef}|${request.opaque_scope_ref}`;
    if (this.inFlightDedupe.has(dedupeKey)) {
      return {
        action: 'deduplicated',
        coalesced_request_id: this.inFlightDedupe.get(dedupeKey),
        error_code: null,
      };
    }

    this.inFlightDedupe.set(dedupeKey, nextRequestId);

    const forwarded = {
      ...request,
      request_id: nextRequestId,
      parent_request_id: request.request_id,
      sub_delegation: {
        permitted: request.sub_delegation.remaining_hops - 1 > 0,
        remaining_hops: request.sub_delegation.remaining_hops - 1,
        cycle_trail: [...request.sub_delegation.cycle_trail, token],
      },
    };

    return {
      action: 'forwarded',
      forwarded_request: forwarded,
      token_appended: token,
      error_code: null,
    };
  }
}

/**
 * Evaluate a full delegated impact assessment across all required branches and
 * emit ALL FIVE requester-visible surfaces (aggregate, §13.7 events, A.1 errors,
 * requester log, and requester export), strictly applying Impact Quantum and
 * Case A–H fail-closed invariants.
 */
export function evaluateAssessment({
  documentId = 'doc_synthetic_001',
  request,
  branches,
  keyRegistry,
  evaluatedAt,
  activeCoverageRef = request.required_coverage_ref,
  activeRevisionDigest = request.proposed_revision_digest,
  verificationMode = 'cryptographic',
  mediatorPolicy = {},
  escalation = null,
}) {
  const events = [];
  const errors = [];
  const requesterLog = [];
  const permittedFindings = [];

  const seenReceiptIds = new Set();
  const seenSignatures = new Set();

  let anyImpact = false;
  let anyStale = false;
  let anyUnconfirmed = false;
  let anyPending = false;
  let anyStructuralOnly = false;
  let escalationRequired = Boolean(escalation?.required);
  let escalationRef = escalation?.escalation_ref ?? null;

  const evalMs = parseRfc3339Ms(evaluatedAt);
  const evalValid = Number.isFinite(evalMs);
  const reqHorizon = validateExpiryHorizon(request?.issued_at, request?.expires_at);
  const reqEvalHorizonExceeded =
    evalValid && reqHorizon.ok && reqHorizon.expires_ms - evalMs > MAX_EXPIRY_HORIZON_MS;
  const requestHorizonValid = evalValid && reqHorizon.ok && !reqEvalHorizonExceeded;
  const requestExpired = requestHorizonValid && evalMs >= reqHorizon.expires_ms;

  let boundExpiresMs = requestHorizonValid ? reqHorizon.expires_ms : NaN;
  let boundExpiresIso = requestHorizonValid ? request.expires_at : evalValid ? evaluatedAt : request?.expires_at;

  if (!evalValid) {
    anyUnconfirmed = true;
    errors.push({
      code: 'impact.invalid_expiry',
      description: 'Evaluation timestamp is missing or not a valid RFC 3339 timestamp; failing closed.',
      metadata: {
        request_id: request.request_id,
        opaque_scope_ref: request.opaque_scope_ref,
      },
    });
  } else if (!reqHorizon.ok) {
    anyUnconfirmed = true;
    errors.push({
      code: reqHorizon.error_code,
      description:
        reqHorizon.error_code === 'impact.expiry_horizon_exceeded'
          ? 'Request validity horizon exceeds the 366-day fail-closed maximum; request cannot clear.'
          : 'Request issued_at or expires_at is missing, unparseable, or non-forward; failing closed.',
      metadata: {
        request_id: request.request_id,
        opaque_scope_ref: request.opaque_scope_ref,
      },
    });
  } else if (reqEvalHorizonExceeded) {
    anyUnconfirmed = true;
    errors.push({
      code: 'impact.expiry_horizon_exceeded',
      description: 'Request expiry exceeds the 366-day fail-closed maximum horizon from evaluation time.',
      metadata: {
        request_id: request.request_id,
        opaque_scope_ref: request.opaque_scope_ref,
      },
    });
  }

  if (activeCoverageRef !== request.required_coverage_ref) {
    anyStale = true;
    errors.push({
      code: 'impact.digest_mismatch',
      description: 'Required coverage set changed after request issuance; affected branches reopened.',
      metadata: {
        request_id: request.request_id,
        opaque_scope_ref: request.opaque_scope_ref,
      },
    });
  }

  // Emit ONE requester-visible OnQueryRouted event without leaking private targetAgentId,
  // branch count, or withheld disclosure levels (§13.7 redaction rule).
  events.push({
    event: 'OnQueryRouted',
    documentId,
    queryId: request.request_id,
    fromAgentId: 'requester',
    toAgentId: 'redacted:mediated',
    disclosureLevel: 'impact-quantum-enforced',
  });

  requesterLog.push({
    timestamp: evaluatedAt,
    action: 'impact.assessment.routed',
    request_id: request.request_id,
    opaque_scope_ref: request.opaque_scope_ref,
    status: 'dispatched',
  });

  if (requestHorizonValid) {
    for (let i = 0; i < branches.length; i += 1) {
      const branch = branches[i];
      const findingRef = branch.finding_ref ?? `fnd_opaque_${String(i + 1).padStart(2, '0')}`;

      // Outbound dispatch check
      const dispatchCheck = checkOutboundDispatch(mediatorPolicy, branch.branch_id, request.opaque_scope_ref);
      if (!dispatchCheck.ok) {
        anyUnconfirmed = true;
        escalationRequired = true;
        errors.push({
          code: dispatchCheck.error_code,
          description: 'Outbound dispatch authorisation failed for an assessment scope.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      // Case E1: Unsupported peer
      if (branch.peer_profile && !checkPeerCapability(branch.peer_profile).supported) {
        anyUnconfirmed = true;
        escalationRequired = true;
        errors.push({
          code: 'impact.profile_unsupported',
          description: 'A required peer does not advertise delegatedImpactAssessment; manual escalation required.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      // Case E2: Ordinary non-profile response (e.g. query.respond / proposal.review-noted)
      if (branch.ordinary_response) {
        anyUnconfirmed = true;
        escalationRequired = true;
        errors.push({
          code: 'impact.profile_unsupported',
          description: 'Ordinary acknowledgement cannot satisfy delegated impact assessment; branch remains unconfirmed.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      // Case E3: Timeout / §10.7 abstention auto-demotion (explicitly forbidden from clearing)
      if (branch.timed_out || branch.salience_auto_demoted) {
        anyUnconfirmed = true;
        anyPending = true;
        escalationRequired = true;
        continue;
      }

      // Case G1/G2: Cycle detected
      if (branch.cycle_detected) {
        anyUnconfirmed = true;
        escalationRequired = true;
        errors.push({
          code: 'impact.cycle_detected',
          description: 'Circular impact referral detected; branch kept unconfirmed.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      // Pending branch (no receipt yet)
      if (!branch.receipt) {
        anyPending = true;
        continue;
      }

      const receipt = branch.receipt;

      // Inbound return check
      const returnCheck = checkInboundReturn(mediatorPolicy, branch.branch_id, request.opaque_scope_ref);
      if (!returnCheck.ok) {
        anyUnconfirmed = true;
        errors.push({
          code: returnCheck.error_code,
          description: 'Inbound return authorisation failed; finding withheld.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      // Case C4: Replay check (same receipt_id or signature reused across branches)
      if (seenReceiptIds.has(receipt.receipt_id) || seenSignatures.has(receipt.signature)) {
        anyStale = true;
        anyUnconfirmed = true;
        errors.push({
          code: 'impact.receipt_replayed',
          description: 'Duplicate or replayed assessment receipt rejected.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }
      seenReceiptIds.add(receipt.receipt_id);
      seenSignatures.add(receipt.signature);

      // Request / scope / revision digest binding (Case C1)
      if (
        receipt.request_id !== request.request_id ||
        receipt.opaque_scope_ref !== request.opaque_scope_ref ||
        receipt.proposed_revision_digest !== activeRevisionDigest
      ) {
        anyStale = true;
        errors.push({
          code: 'impact.digest_mismatch',
          description: 'Receipt revision digest or scope does not match active request.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      // Fail-closed 366-day validity horizon & request-bound check on receipt (Case C6)
      const rcptHorizon = validateExpiryHorizon(receipt.assessed_at, receipt.expires_at, {
        parentExpiresIso: request.expires_at,
      });
      if (!rcptHorizon.ok) {
        anyUnconfirmed = true;
        errors.push({
          code: rcptHorizon.error_code,
          description:
            rcptHorizon.error_code === 'impact.expiry_horizon_exceeded'
              ? 'Assessment receipt validity horizon exceeds the 366-day maximum or outlives the governing request.'
              : 'Assessment receipt assessed_at or expires_at is missing, unparseable, or non-forward; failing closed.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      if (rcptHorizon.expires_ms - evalMs > MAX_EXPIRY_HORIZON_MS) {
        anyUnconfirmed = true;
        errors.push({
          code: 'impact.expiry_horizon_exceeded',
          description: 'Assessment receipt expiry exceeds the 366-day maximum horizon from evaluation time.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      // Freshness / expiry / Mandate revocation check (Case C2)
      const receiptExpired = evalMs >= rcptHorizon.expires_ms;
      if (requestExpired || receiptExpired || branch.mandate_revoked) {
        anyStale = true;
        errors.push({
          code: 'impact.key_revoked',
          description: 'Assessment receipt or governing reviewer authority is expired or revoked.',
          metadata: { request_id: request.request_id, opaque_scope_ref: request.opaque_scope_ref },
        });
        continue;
      }

      // Cryptographic verification (Case F)
      const branchMode = branch.verification_mode ?? verificationMode;
      const sigResult = verifyReceiptSignature(receipt, keyRegistry, { mode: branchMode });
      if (!sigResult.ok) {
        anyUnconfirmed = true;
        if (sigResult.verification_level === 'structural') {
          anyStructuralOnly = true;
        }
        errors.push({
          code: sigResult.error_code,
          description: 'Receipt cryptographic verification did not pass; branch cannot clear.',
          metadata: {
            request_id: request.request_id,
            opaque_scope_ref: request.opaque_scope_ref,
            verification_level: sigResult.verification_level,
          },
        });
        continue;
      }

      // Clamp aggregate expiry to the earliest accepted bound: min(request.expires_at, ...acceptedReceipts.expires_at)
      if (rcptHorizon.expires_ms < boundExpiresMs) {
        boundExpiresMs = rcptHorizon.expires_ms;
        boundExpiresIso = receipt.expires_at;
      }

      // Apply per-dimension Impact Quantum ceilings
      const effectiveQuantum = computeEffectiveQuantum(
        request.requested_quantum,
        receipt.quantum_applied,
        branch.policy_quantum ?? mediatorPolicy.defaultQuantum,
      );

      const filtered = applyImpactQuantum(receipt.verdict, receipt.findings, effectiveQuantum, findingRef);

      // Internal tri-state: withheld/unconfirmed verdict NEVER counts as no_impact_confirmed
      if (filtered.verdict === 'impact_identified') {
        anyImpact = true;
        permittedFindings.push(filtered);
      } else if (filtered.verdict === 'unconfirmed') {
        anyUnconfirmed = true;
      } else if (filtered.verdict === 'no_impact_confirmed') {
        // Include permitted finding entry only when an allowed exception (or other allowed dimension) is present
        if (Object.keys(filtered).length > 2) {
          permittedFindings.push(filtered);
        }
      }
    }
  }

  // Determine orthogonal impact_status x coverage_status + Case F verification_level
  const verificationLevel = anyStructuralOnly || verificationMode === 'structural' ? 'structural' : 'cryptographic';

  let coverageStatus;
  if (anyStale) {
    coverageStatus = 'stale';
  } else if (anyPending) {
    coverageStatus = 'incomplete';
  } else if (anyUnconfirmed || verificationLevel === 'structural' || branches.length === 0) {
    coverageStatus = 'unconfirmed';
  } else {
    coverageStatus = 'complete';
  }

  let impactStatus;
  if (anyImpact) {
    impactStatus = 'impact_identified';
  } else if (coverageStatus === 'complete' && verificationLevel === 'cryptographic') {
    impactStatus = 'no_impact_confirmed';
  } else {
    impactStatus = 'unconfirmed';
  }

  // Double-check Case F runtime invariant unconditionally
  if (verificationLevel === 'structural' && (coverageStatus === 'complete' || impactStatus === 'no_impact_confirmed')) {
    throw new Error('Case F invariant violated: structural verification attempted clearance/complete coverage');
  }

  // Double-check 366-day validity horizon invariant unconditionally on any active clearance
  if (coverageStatus === 'complete' || impactStatus === 'no_impact_confirmed') {
    const aggHorizon = validateExpiryHorizon(evaluatedAt, boundExpiresIso);
    if (!aggHorizon.ok) {
      throw new Error(`Validity horizon invariant violated: ${aggHorizon.reason}`);
    }
  }

  const aggregate = {
    profile: PROFILE_ID,
    request_id: request.request_id,
    proposed_revision_digest: activeRevisionDigest,
    opaque_scope_ref: request.opaque_scope_ref,
    impact_status: impactStatus,
    coverage_status: coverageStatus,
    verification_level: verificationLevel,
    authorises_execution: false,
    evaluated_at: evaluatedAt,
    expires_at: boundExpiresIso,
    permitted_findings: permittedFindings,
    escalation_required: escalationRequired,
    escalation_ref: escalationRef,
  };

  events.push({
    event: 'OnQueryAnswered',
    documentId,
    queryId: request.request_id,
    mediationAction: impactStatus === 'no_impact_confirmed' ? 'cleared_within_quantum' : 'mediated_status_returned',
  });

  requesterLog.push({
    timestamp: evaluatedAt,
    action: 'impact.assessment.evaluated',
    request_id: request.request_id,
    opaque_scope_ref: request.opaque_scope_ref,
    impact_status: aggregate.impact_status,
    coverage_status: aggregate.coverage_status,
    verification_level: aggregate.verification_level,
    authorises_execution: false,
  });

  const exportPack = {
    export_format: 'pact.impact-assessment.export/v0.1',
    exported_at: evaluatedAt,
    aggregate,
    error_codes: errors.map((e) => e.code),
  };

  return {
    aggregate,
    events,
    errors: { errors },
    requester_log: requesterLog,
    export_pack: exportPack,
  };
}

/**
 * §25.6 Execution Guard check (Case D):
 * An impact assessment aggregate — even `no_impact_confirmed` + `complete` —
 * NEVER satisfies §25.6 apply attestation for `external-irreversible` effects.
 */
export function attemptGuardedApply({ aggregate, authorizationProof = null, effectClass = 'external-irreversible' }) {
  if (effectClass === 'external-irreversible' && !authorizationProof) {
    return {
      allowed: false,
      state: 'AwaitingAttestation',
      error: {
        errors: [
          {
            code: 'impact.execution_guard_blocked',
            description: 'Impact assessment aggregate never authorises execution; §25.6 authorization_proof required.',
            metadata: {
              request_id: aggregate.request_id,
              authorises_execution: aggregate.authorises_execution,
            },
          },
        ],
      },
    };
  }
  return { allowed: true, state: 'Attested', error: null };
}

/**
 * §20.6 Escalation suspension helper (Case D):
 * Suspends operations exceeding delegated `commitment_authority` with a
 * single-use `challenge_nonce` and retry binding.
 */
export function evaluateCommitmentAuthority({ requestId, proposedValue, delegatedLimit, challengeNonce, escalationRef }) {
  if (proposedValue > delegatedLimit) {
    return {
      escalated: true,
      extension_key: 'au.tailor.pact/mandate-escalation',
      escalation_required: true,
      escalation_ref: escalationRef,
      challenge_nonce: challengeNonce,
      retry_binding: {
        request_id: requestId,
        single_use_nonce: challengeNonce,
      },
    };
  }
  return { escalated: false, escalation_required: false, escalation_ref: null };
}

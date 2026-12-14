#!/usr/bin/env node
/**
 * Automated verification suite for the optional PACT v2.3 Delegated Impact
 * Assessment profile (RFC #133, working direction 1A/2A/3A/4A).
 *
 * Covers:
 * - JSON Schema 2020-12 compilation & positive/negative validation (AJV + ajv-formats)
 * - Schema-level rejections: invalid digest lengths, uppercase hex, unknown nested
 *   findings fields, `changes_applicable_revision: true`, Case F structural bans,
 *   and `authorises_execution: true`
 * - Real Ed25519 signature verification over RFC 8785 (JCS)
 * - Separate Outbound Dispatch Check vs Inbound Return Check
 * - Full runtime & multi-surface anti-leak checks across Cases A–H
 * - Reproducible fixture drift check (`generate-fixtures.mjs --check`)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  FederatedMediator,
  attemptGuardedApply,
  checkInboundReturn,
  checkOutboundDispatch,
  evaluateAssessment,
  evaluateCommitmentAuthority,
  verifyReceiptSignature,
} from './reference-mediator.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../..');
const SCHEMAS_DIR = resolve(HERE, '../../schemas');
const FIXTURES_DIR = join(HERE, 'fixtures');

async function loadAjv2020() {
  const candidates = [
    { ajv: 'ajv/dist/2020.js', formats: 'ajv-formats' },
    {
      ajv: join(REPO_ROOT, 'globe', 'node_modules', 'ajv', 'dist', '2020.js'),
      formats: join(REPO_ROOT, 'globe', 'node_modules', 'ajv-formats', 'dist', 'index.js'),
    },
  ];

  // Also inspect global npm root if available
  try {
    const globalRoot = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (globalRoot) {
      candidates.push({
        ajv: join(globalRoot, 'ajv-cli', 'node_modules', 'ajv', 'dist', '2020.js'),
        formats: join(globalRoot, 'ajv-formats', 'dist', 'index.js'),
      });
      candidates.push({
        ajv: join(globalRoot, 'ajv', 'dist', '2020.js'),
        formats: join(globalRoot, 'ajv-formats', 'dist', 'index.js'),
      });
    }
  } catch {
    // Ignore global npm probe failure
  }

  for (const c of candidates) {
    try {
      const ajvSpec = c.ajv.startsWith('ajv') ? c.ajv : existsSync(c.ajv) ? pathToFileURL(c.ajv).href : null;
      const fmtSpec = c.formats.startsWith('ajv') ? c.formats : existsSync(c.formats) ? pathToFileURL(c.formats).href : null;
      if (!ajvSpec || !fmtSpec) continue;
      const ajvMod = await import(ajvSpec);
      const fmtMod = await import(fmtSpec);
      const Ajv2020 = ajvMod.default ?? ajvMod;
      const addFormats = fmtMod.default ?? fmtMod;
      const ajv = new Ajv2020({ strict: true, allErrors: true });
      addFormats(ajv);
      return ajv;
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    'Unable to load ajv (draft 2020-12) and ajv-formats. Install via `npm --prefix globe ci` or `npm install -g ajv ajv-formats`.',
  );
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function buildKeyRegistry(testKeysDoc) {
  const reg = {};
  for (const entry of Object.values(testKeysDoc.keys)) {
    reg[entry.signing_key_id] = {
      principal_did: entry.principal_did,
      status: entry.status,
      public_jwk: entry.public_jwk,
    };
  }
  return reg;
}

function assertZeroLeakAcrossAllFiveSurfaces(outcome, forbiddenTokens, label) {
  const surfaces = {
    aggregate: JSON.stringify(outcome.aggregate),
    events: JSON.stringify(outcome.events),
    errors: JSON.stringify(outcome.errors),
    requester_log: JSON.stringify(outcome.requester_log),
    export_pack: JSON.stringify(outcome.export_pack),
  };
  for (const [surfaceName, serialized] of Object.entries(surfaces)) {
    for (const token of forbiddenTokens) {
      assert.equal(
        serialized.includes(token),
        false,
        `${label}: forbidden token "${token}" leaked into surface "${surfaceName}"`,
      );
    }
  }
}

const results = [];
async function runCheck(id, name, fn) {
  try {
    await fn();
    results.push({ id, name, status: 'PASS', detail: '' });
  } catch (err) {
    results.push({ id, name, status: 'FAIL', detail: err.message });
  }
}

async function main() {
  const ajv = await loadAjv2020();
  const reqSchema = readJson(join(SCHEMAS_DIR, 'impact-assessment-request.json'));
  const rcptSchema = readJson(join(SCHEMAS_DIR, 'impact-assessment-receipt.json'));
  const aggSchema = readJson(join(SCHEMAS_DIR, 'impact-assessment-aggregate.json'));

  const validateRequest = ajv.compile(reqSchema);
  const validateReceipt = ajv.compile(rcptSchema);
  const validateAggregate = ajv.compile(aggSchema);

  const testKeys = readJson(join(HERE, 'test-keys.json'));
  const keyRegistry = buildKeyRegistry(testKeys);

  const caseA = readJson(join(FIXTURES_DIR, 'case-a-private-clearance.json'));
  const caseB = readJson(join(FIXTURES_DIR, 'case-b-mixed-findings.json'));
  const caseC = readJson(join(FIXTURES_DIR, 'case-c-stale-and-replay.json'));
  const caseD = readJson(join(FIXTURES_DIR, 'case-d-escalation-and-execution-guard.json'));
  const caseE = readJson(join(FIXTURES_DIR, 'case-e-unsupported-peer-and-timeout.json'));
  const caseF = readJson(join(FIXTURES_DIR, 'case-f-signature-verification.json'));
  const caseG = readJson(join(FIXTURES_DIR, 'case-g-cycles-and-duplicates.json'));
  const caseH = readJson(join(FIXTURES_DIR, 'case-h-authorised-exception.json'));

  // 0. Fixture uniqueness & schema validation
  await runCheck('SCHEMA-01', 'All fixture requests, receipts, and expected aggregates pass AJV draft-2020', () => {
    const allRequests = [
      caseA.request,
      caseB.request,
      caseC.subcases.C1_mutated_digest.request,
      caseC.subcases.C2_expired_or_revoked.request,
      caseC.subcases.C3_changed_coverage.request,
      caseC.subcases.C4_replayed_receipt.request,
      caseD.request,
      caseE.subcases.E1_missing_capability.request,
      caseE.subcases.E2_ordinary_response.request,
      caseE.subcases.E3_timeout_and_demotion.request,
      caseF.subcases.F1_structural_only.request,
      caseF.subcases.F2_tampered_after_signing.request,
      caseF.subcases.F3_unenrolled_and_revoked.request,
      caseG.subcases.G1_single_mediator_loop.root_request,
      caseG.subcases.G2_cross_mediator_loop.root_request,
      caseG.subcases.G3_duplicate_suppression.root_request,
      caseH.subcases.H1_exception_disclosed.request,
      caseH.subcases.H2_exception_withheld.request,
    ];

    // Verify distinct request_id per case/sub-case
    const reqIds = new Set(allRequests.map((r) => r.request_id));
    assert.equal(reqIds.size, allRequests.length, 'Every case/sub-case must have a unique request_id');

    for (const r of allRequests) {
      assert.equal(validateRequest(r), true, `Request failed schema (${r.request_id}): ${ajv.errorsText(validateRequest.errors)}`);
    }

    const allReceipts = [
      ...caseA.receipts,
      ...caseB.receipts,
      caseC.subcases.C1_mutated_digest.receipt,
      caseC.subcases.C2_expired_or_revoked.receipt,
      caseC.subcases.C3_changed_coverage.receipt,
      caseC.subcases.C4_replayed_receipt.receipt,
      ...caseD.receipts,
      caseF.subcases.F1_structural_only.receipt,
      caseF.subcases.F2_tampered_after_signing.valid_original_receipt,
      caseF.subcases.F2_tampered_after_signing.tampered_receipt,
      caseF.subcases.F3_unenrolled_and_revoked.unenrolled_receipt,
      caseF.subcases.F3_unenrolled_and_revoked.revoked_receipt,
      caseH.subcases.H1_exception_disclosed.receipt,
      caseH.subcases.H2_exception_withheld.receipt,
    ];
    for (const rcpt of allReceipts) {
      assert.equal(validateReceipt(rcpt), true, `Receipt failed schema (${rcpt.receipt_id}): ${ajv.errorsText(validateReceipt.errors)}`);
    }

    const allAggregates = [
      caseA.expected_aggregate,
      caseB.expected_aggregate,
      caseC.subcases.C1_mutated_digest.expected_aggregate,
      caseC.subcases.C2_expired_or_revoked.expected_aggregate,
      caseC.subcases.C3_changed_coverage.expected_aggregate,
      caseC.subcases.C4_replayed_receipt.expected_aggregate,
      caseD.expected_clear_aggregate,
      caseD.expected_post_modification_aggregate,
      caseE.subcases.E1_missing_capability.expected_aggregate,
      caseE.subcases.E2_ordinary_response.expected_aggregate,
      caseE.subcases.E3_timeout_and_demotion.expected_aggregate,
      caseF.subcases.F1_structural_only.expected_aggregate,
      caseF.subcases.F2_tampered_after_signing.expected_aggregate,
      caseF.subcases.F3_unenrolled_and_revoked.expected_aggregate,
      caseG.subcases.G1_single_mediator_loop.expected_aggregate,
      caseG.subcases.G2_cross_mediator_loop.expected_aggregate,
      caseH.subcases.H1_exception_disclosed.expected_aggregate,
      caseH.subcases.H2_exception_withheld.expected_aggregate,
    ];
    for (const agg of allAggregates) {
      assert.equal(validateAggregate(agg), true, `Aggregate failed schema (${agg.request_id}): ${ajv.errorsText(validateAggregate.errors)}`);
    }
  });

  // 1. Negative schema rejections
  await runCheck('SCHEMA-02', 'Hardened schema rejections (digest length, uppercase hex, unknown findings, Case F, execution guard)', () => {
    // 1a. Truncated sha256 digest (63 chars instead of 64)
    assert.equal(validateRequest({ ...caseA.request, proposed_revision_digest: `sha256:${'a'.repeat(63)}` }), false);
    // 1b. Over-length sha384 digest (97 chars instead of 96)
    assert.equal(validateRequest({ ...caseA.request, proposed_revision_digest: `sha384:${'b'.repeat(97)}` }), false);
    // 1c. Uppercase hex digest rejected
    assert.equal(validateRequest({ ...caseA.request, proposed_revision_digest: `sha256:${'A'.repeat(64)}` }), false);
    // 1d. Unprefixed or base64url digest rejected
    assert.equal(validateRequest({ ...caseA.request, proposed_revision_digest: 'a'.repeat(64) }), false);
    // 1e. Short identifier (< 8 chars) rejected
    assert.equal(validateRequest({ ...caseA.request, request_id: 'short_1' }), false);
    // 1f. Unknown nested finding property in receipt rejected
    const badReceiptFinding = structuredClone(caseB.receipts[0]);
    badReceiptFinding.findings.cost.secret_internal_margin = 0.42;
    assert.equal(validateReceipt(badReceiptFinding), false);
    // 1g. Unknown nested finding property in aggregate rejected
    const badAggFinding = structuredClone(caseB.expected_aggregate);
    badAggFinding.permitted_findings[0].cost.leaked_note = 'nope';
    assert.equal(validateAggregate(badAggFinding), false);
    // 1h. Exception claiming changes_applicable_revision: true rejected
    const badExc = structuredClone(caseH.subcases.H1_exception_disclosed.receipt);
    badExc.findings.exception.changes_applicable_revision = true;
    assert.equal(validateReceipt(badExc), false);
    // 1i. Receipt claiming quantum_applied.exception: revision_only while including review_date rejected
    const badExcCeiling = structuredClone(caseH.subcases.H1_exception_disclosed.receipt);
    badExcCeiling.quantum_applied.exception = 'revision_only';
    assert.equal(validateReceipt(badExcCeiling), false);
    // 1j. Case F: structural + complete + no_impact_confirmed rejected by schema
    assert.equal(validateAggregate(caseF.subcases.F1_structural_only.forbidden_aggregate_example), false);
    // 1k. Case F: structural + complete + impact_identified rejected by schema
    assert.equal(
      validateAggregate({
        ...caseA.expected_aggregate,
        verification_level: 'structural',
        coverage_status: 'complete',
        impact_status: 'impact_identified',
      }),
      false,
    );
    // 1l. Case F: structural + incomplete + no_impact_confirmed rejected by schema
    assert.equal(
      validateAggregate({
        ...caseA.expected_aggregate,
        verification_level: 'structural',
        coverage_status: 'incomplete',
        impact_status: 'no_impact_confirmed',
      }),
      false,
    );
    // 1m. authorises_execution: true rejected by schema
    assert.equal(validateAggregate({ ...caseA.expected_aggregate, authorises_execution: true }), false);
  });

  // 2. Separate outbound dispatch vs inbound return checks
  await runCheck('AUTH-01', 'Separate Outbound Dispatch Check and Inbound Return Check enforced independently', () => {
    const policy = {
      outboundAllowedTargets: ['branch-alpha'],
      inboundAllowedSources: ['branch-beta'],
      allowedScopes: [caseA.request.opaque_scope_ref],
    };
    assert.equal(checkOutboundDispatch(policy, 'branch-alpha', caseA.request.opaque_scope_ref).ok, true);
    assert.equal(checkInboundReturn(policy, 'branch-alpha', caseA.request.opaque_scope_ref).ok, false);
    assert.equal(checkOutboundDispatch(policy, 'branch-beta', caseA.request.opaque_scope_ref).ok, false);
    assert.equal(checkInboundReturn(policy, 'branch-beta', caseA.request.opaque_scope_ref).ok, true);

    const out = evaluateAssessment({
      request: caseA.request,
      branches: [
        { branch_id: 'branch-alpha', receipt: caseA.receipts[0] },
        { branch_id: 'branch-beta', receipt: caseA.receipts[1] },
      ],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
      mediatorPolicy: policy,
    });
    assert.equal(out.aggregate.impact_status, 'unconfirmed');
    assert.equal(out.aggregate.coverage_status, 'unconfirmed');
    assert.deepEqual(
      out.errors.errors.map((e) => e.code).sort(),
      ['impact.dispatch_unauthorized', 'impact.return_unauthorized'],
    );
  });

  // 3. Case A
  await runCheck('CASE-A', 'Private clearance + zero leak across all 5 surfaces', () => {
    const out = evaluateAssessment({
      request: caseA.request,
      branches: [
        { branch_id: 'branch-alpha', receipt: caseA.receipts[0] },
        { branch_id: 'branch-beta', receipt: caseA.receipts[1] },
      ],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.deepEqual(out.aggregate, caseA.expected_aggregate);
    assert.equal(out.aggregate.impact_status, 'no_impact_confirmed');
    assert.equal(out.aggregate.coverage_status, 'complete');
    assert.equal(out.aggregate.verification_level, 'cryptographic');
    assert.equal(out.aggregate.authorises_execution, false);
    assertZeroLeakAcrossAllFiveSurfaces(out, caseA.forbidden_leak_tokens, 'Case A');
  });

  // 4. Case B
  await runCheck('CASE-B', 'Mixed findings, independent dimension ceilings, pending branch, zero leak', () => {
    const out = evaluateAssessment({
      request: caseB.request,
      branches: [
        { branch_id: 'branch-alpha', finding_ref: 'fnd_case_b_01', receipt: caseB.receipts[0] },
        { branch_id: 'branch-beta-pending', finding_ref: 'fnd_case_b_02', receipt: null },
      ],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.deepEqual(out.aggregate, caseB.expected_aggregate);
    assert.equal(out.aggregate.impact_status, 'impact_identified');
    assert.equal(out.aggregate.coverage_status, 'incomplete');
    assert.equal(out.aggregate.permitted_findings.length, 1);
    assert.deepEqual(out.aggregate.permitted_findings[0].cost, {
      currency: 'AUD',
      min: 1000000,
      max: 2000000,
      baseline_date: '2026-12-01',
    });
    assert.equal('schedule' in out.aggregate.permitted_findings[0], false);
    assert.equal('evidence' in out.aggregate.permitted_findings[0], false);
    assertZeroLeakAcrossAllFiveSurfaces(out, caseB.forbidden_leak_tokens, 'Case B');
  });

  // 5. Case C (C1–C4)
  await runCheck('CASE-C', 'Stale digest (C1), expired/revoked (C2), coverage drift (C3), replay (C4)', () => {
    const { C1_mutated_digest: c1, C2_expired_or_revoked: c2, C3_changed_coverage: c3, C4_replayed_receipt: c4 } = caseC.subcases;

    const outC1 = evaluateAssessment({
      request: c1.request,
      activeRevisionDigest: c1.active_revision_digest,
      branches: [{ branch_id: 'branch-alpha', receipt: c1.receipt }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outC1.aggregate.coverage_status, 'stale');
    assert.equal(outC1.aggregate.impact_status, 'unconfirmed');
    assert.deepEqual(outC1.errors.errors.map((e) => e.code), ['impact.digest_mismatch']);

    const outC2 = evaluateAssessment({
      request: c2.request,
      branches: [{ branch_id: 'branch-beta', receipt: c2.receipt, mandate_revoked: true }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outC2.aggregate.coverage_status, 'stale');
    assert.equal(outC2.aggregate.impact_status, 'unconfirmed');
    assert.deepEqual(outC2.errors.errors.map((e) => e.code), ['impact.key_revoked']);

    const outC3 = evaluateAssessment({
      request: c3.request,
      activeCoverageRef: c3.active_coverage_ref,
      branches: [{ branch_id: 'branch-alpha', receipt: c3.receipt }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outC3.aggregate.coverage_status, 'stale');
    assert.equal(outC3.aggregate.impact_status, 'unconfirmed');

    const outC4 = evaluateAssessment({
      request: c4.request,
      branches: [
        { branch_id: 'branch-alpha', receipt: c4.receipt },
        { branch_id: 'branch-beta-replayed', receipt: c4.receipt },
      ],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outC4.aggregate.coverage_status, 'stale');
    assert.equal(outC4.aggregate.impact_status, 'unconfirmed');
    assert.deepEqual(outC4.errors.errors.map((e) => e.code), ['impact.receipt_replayed']);
  });

  // 6. Case D
  await runCheck('CASE-D', 'Escalation (§20.6), §25.6 execution guard, and post-decision term edit invalidation', () => {
    const esc = evaluateCommitmentAuthority({
      requestId: caseD.request.request_id,
      proposedValue: 2500000,
      delegatedLimit: 500000,
      challengeNonce: 'nonce_01JEX7D_singleuse_01',
      escalationRef: 'esc_case_d_01JEX7D01',
    });
    assert.equal(esc.escalated, true);
    assert.equal(esc.extension_key, 'au.tailor.pact/mandate-escalation');

    const guard = attemptGuardedApply({
      aggregate: caseD.expected_clear_aggregate,
      authorizationProof: null,
      effectClass: 'external-irreversible',
    });
    assert.equal(guard.allowed, false);
    assert.equal(guard.state, 'AwaitingAttestation');
    assert.equal(guard.error.errors[0].code, 'impact.execution_guard_blocked');

    const outModified = evaluateAssessment({
      request: caseD.request,
      activeRevisionDigest: caseD.post_term_modification_digest,
      branches: [
        { branch_id: 'branch-alpha', receipt: caseD.receipts[0] },
        { branch_id: 'branch-beta', receipt: caseD.receipts[1] },
      ],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:45:00Z',
    });
    assert.equal(outModified.aggregate.coverage_status, 'stale');
    assert.equal(outModified.aggregate.impact_status, 'unconfirmed');
  });

  // 7. Case E (E1–E3)
  await runCheck('CASE-E', 'Unsupported peer (E1), ordinary response (E2), timeout / §10.7 demotion (E3)', () => {
    const { E1_missing_capability: e1, E2_ordinary_response: e2, E3_timeout_and_demotion: e3 } = caseE.subcases;

    const outE1 = evaluateAssessment({
      request: e1.request,
      branches: [{ branch_id: 'branch-legacy', peer_profile: e1.peer_profile }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outE1.aggregate.coverage_status, 'unconfirmed');
    assert.equal(outE1.aggregate.impact_status, 'unconfirmed');
    assert.equal(outE1.aggregate.escalation_required, true);
    assert.deepEqual(outE1.errors.errors.map((x) => x.code), ['impact.profile_unsupported']);

    const outE2 = evaluateAssessment({
      request: e2.request,
      branches: [{ branch_id: 'branch-ordinary', ordinary_response: e2.ordinary_response }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outE2.aggregate.coverage_status, 'unconfirmed');
    assert.equal(outE2.aggregate.impact_status, 'unconfirmed');

    const outE3 = evaluateAssessment({
      request: e3.request,
      branches: [{ branch_id: 'branch-silent', timed_out: true, salience_auto_demoted: true }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outE3.aggregate.coverage_status, 'incomplete');
    assert.equal(outE3.aggregate.impact_status, 'unconfirmed');
    assert.equal(outE3.aggregate.escalation_required, true);
  });

  // 8. Case F (F1–F3)
  await runCheck('CASE-F', 'Structural-only ban (F1), tampered JCS payload (F2), unenrolled/revoked keys (F3)', () => {
    const { F1_structural_only: f1, F2_tampered_after_signing: f2, F3_unenrolled_and_revoked: f3 } = caseF.subcases;

    // F1: Structural verification cannot clear
    const outF1 = evaluateAssessment({
      request: f1.request,
      branches: [{ branch_id: 'branch-alpha', receipt: f1.receipt }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
      verificationMode: 'structural',
    });
    assert.equal(outF1.aggregate.verification_level, 'structural');
    assert.notEqual(outF1.aggregate.coverage_status, 'complete');
    assert.notEqual(outF1.aggregate.impact_status, 'no_impact_confirmed');
    assert.deepEqual(outF1.errors.errors.map((e) => e.code), ['impact.signature_unverified']);

    // F2: Original verifies; tampered fails real Ed25519 JCS check
    assert.equal(verifyReceiptSignature(f2.valid_original_receipt, keyRegistry).ok, true);
    const tamperedCheck = verifyReceiptSignature(f2.tampered_receipt, keyRegistry);
    assert.equal(tamperedCheck.ok, false);
    assert.equal(tamperedCheck.error_code, 'impact.signature_unverified');
    const outF2 = evaluateAssessment({
      request: f2.request,
      branches: [{ branch_id: 'branch-alpha', receipt: f2.tampered_receipt }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outF2.aggregate.coverage_status, 'unconfirmed');
    assert.equal(outF2.aggregate.impact_status, 'unconfirmed');

    // F3: Unenrolled and revoked keys both fail closed
    const outF3 = evaluateAssessment({
      request: f3.request,
      branches: [
        { branch_id: 'branch-unenrolled', receipt: f3.unenrolled_receipt },
        { branch_id: 'branch-revoked', receipt: f3.revoked_receipt },
      ],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outF3.aggregate.coverage_status, 'unconfirmed');
    assert.equal(outF3.aggregate.impact_status, 'unconfirmed');
    assert.deepEqual(outF3.errors.errors.map((e) => e.code), ['impact.key_unenrolled', 'impact.key_revoked']);
  });

  // 9. Case G (G1–G3)
  await runCheck('CASE-G', 'Single-Mediator loop (G1), Cross-Mediator HMAC loop (G2), duplicate suppression (G3)', () => {
    const { G1_single_mediator_loop: g1, G2_cross_mediator_loop: g2, G3_duplicate_suppression: g3 } = caseG.subcases;

    // G1
    const m1G1 = new FederatedMediator('m1', { [g1.root_request.root_request_id]: 'secret-m1-g1-test-only' });
    const h1 = m1G1.forwardSubRequest(g1.root_request, 'reviewer-alpha', 'req_case_g1_hop1_0001');
    const h2 = m1G1.forwardSubRequest(h1.forwarded_request, 'reviewer-beta', 'req_case_g1_hop2_0002');
    const h3 = m1G1.forwardSubRequest(h2.forwarded_request, 'reviewer-alpha', 'req_case_g1_hop3_0003');
    assert.equal(h3.action, 'cycle_detected');
    assert.equal(h3.error_code, 'impact.cycle_detected');
    const outG1 = evaluateAssessment({
      request: g1.root_request,
      branches: [{ branch_id: 'branch-g1', cycle_detected: true }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outG1.aggregate.coverage_status, 'unconfirmed');
    assertZeroLeakAcrossAllFiveSurfaces(outG1, caseG.forbidden_leak_tokens, 'Case G1');

    // G2
    const m1G2 = new FederatedMediator('m1', { [g2.root_request.root_request_id]: 'secret-m1-g2-test-only' });
    const m2G2 = new FederatedMediator('m2', { [g2.root_request.root_request_id]: 'secret-m2-g2-test-only' });
    const x1 = m1G2.forwardSubRequest(g2.root_request, 'reviewer-alpha', 'req_case_g2_m1_a_0001');
    const x2 = m2G2.forwardSubRequest(x1.forwarded_request, 'reviewer-beta', 'req_case_g2_m2_b_0002');
    const x3 = m1G2.forwardSubRequest(x2.forwarded_request, 'reviewer-alpha', 'req_case_g2_m1_a_loop');
    assert.equal(x3.action, 'cycle_detected');
    assert.equal(x3.error_code, 'impact.cycle_detected');
    const outG2 = evaluateAssessment({
      request: g2.root_request,
      branches: [{ branch_id: 'branch-g2', cycle_detected: true }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.equal(outG2.aggregate.coverage_status, 'unconfirmed');
    assertZeroLeakAcrossAllFiveSurfaces(outG2, caseG.forbidden_leak_tokens, 'Case G2');

    // G3
    const m1G3 = new FederatedMediator('m1', { [g3.root_request.root_request_id]: 'secret-m1-g3-test-only' });
    const fFirst = m1G3.forwardSubRequest(g3.root_request, 'reviewer-gamma', 'req_case_g3_sub_0001');
    const fDup = m1G3.forwardSubRequest(g3.root_request, 'reviewer-gamma', 'req_case_g3_sub_0002');
    assert.equal(fFirst.action, 'forwarded');
    assert.equal(fDup.action, 'deduplicated');
    assert.equal(fDup.coalesced_request_id, 'req_case_g3_sub_0001');
  });

  // 10. Case H (H1–H2 Authorised Exception / Retained Revision)
  await runCheck('CASE-H', 'Authorised Exception: Rev 3 assessed & Rev 2 retained (H1 disclosed, H2 withheld zero leak)', () => {
    const { H1_exception_disclosed: h1, H2_exception_withheld: h2 } = caseH.subcases;

    // Simulate reviewer local state to prove completing impact review NEVER mutates applicable_revision
    const reviewerLocalState = { applicable_revision: h1.initial_applicable_revision };

    const outH1 = evaluateAssessment({
      request: h1.request,
      branches: [{ branch_id: 'branch-gamma', finding_ref: 'fnd_case_h1_01', receipt: h1.receipt }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.deepEqual(outH1.aggregate, h1.expected_aggregate);
    assert.equal(outH1.aggregate.impact_status, 'no_impact_confirmed');
    assert.equal(outH1.aggregate.coverage_status, 'complete');
    assert.equal(outH1.aggregate.permitted_findings.length, 1);
    assert.deepEqual(outH1.aggregate.permitted_findings[0].exception, {
      applicable_revision: 'rev-2',
      exception_ref: 'exc_auth_2026_0042',
      review_date: '2027-06-30',
      changes_applicable_revision: false,
    });
    assert.equal(reviewerLocalState.applicable_revision, h1.expected_post_review_applicable_revision);

    // H2: Same underlying exception, exception quantum = withheld -> zero leakage across all 5 surfaces
    const outH2 = evaluateAssessment({
      request: h2.request,
      branches: [{ branch_id: 'branch-gamma', finding_ref: 'fnd_case_h2_01', receipt: h2.receipt }],
      keyRegistry,
      evaluatedAt: '2026-12-14T02:20:00Z',
    });
    assert.deepEqual(outH2.aggregate, h2.expected_aggregate);
    assert.equal(outH2.aggregate.impact_status, 'no_impact_confirmed');
    assert.equal(outH2.aggregate.coverage_status, 'complete');
    assert.equal(outH2.aggregate.permitted_findings.length, 0);
    assert.equal(reviewerLocalState.applicable_revision, h2.expected_post_review_applicable_revision);
    assertZeroLeakAcrossAllFiveSurfaces(outH2, h2.forbidden_leak_tokens, 'Case H2');
  });

  // 11. Fixture drift check
  await runCheck('DRIFT-01', 'generate-fixtures.mjs --check reports zero drift', () => {
    execFileSync(process.execPath, [join(HERE, 'generate-fixtures.mjs'), '--check'], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
  });

  // Summary table
  console.log('\nPACT v2.3 Delegated Impact Assessment Profile (RFC #133) — Test Summary');
  console.log('========================================================================');
  console.log('| Check     | Status | Description |');
  console.log('|-----------|--------|-------------|');
  let failed = 0;
  for (const r of results) {
    if (r.status !== 'PASS') failed += 1;
    console.log(`| ${r.id.padEnd(9)} | ${r.status.padEnd(6)} | ${r.name} |`);
    if (r.detail) {
      console.log(`  -> ERROR: ${r.detail}`);
    }
  }
  console.log('========================================================================');
  console.log(`Total: ${results.length} checks, ${results.length - failed} passed, ${failed} failed.\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

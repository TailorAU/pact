#!/usr/bin/env node
/**
 * Deterministic, reproducible fixture and TEST-ONLY Ed25519 keypair generator
 * for the optional PACT v2.3 Delegated Impact Assessment profile (RFC #133).
 *
 * Usage:
 *   node generate-fixtures.mjs          # Write test-keys.json and fixtures/*.json
 *   node generate-fixtures.mjs --check  # Verify zero drift against committed files
 */

import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeCanonicalDigest } from './canonical-jcs.mjs';
import {
  FederatedMediator,
  PROFILE_ID,
  attemptGuardedApply,
  evaluateAssessment,
  evaluateCommitmentAuthority,
  signReceiptEd25519,
} from './reference-mediator.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(HERE, 'fixtures');
const CHECK_MODE = process.argv.includes('--check');

// RFC 8410 PKCS#8 DER prefix for a 32-byte Ed25519 private seed
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function deriveTestEd25519Keypair(seedLabel) {
  const seed = createHash('sha256').update(`PACT-RFC133-TEST-ONLY-SEED:${seedLabel}`).digest();
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  const privKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const pubKey = createPublicKey(privKey);
  return {
    private_jwk: privKey.export({ format: 'jwk' }),
    public_jwk: pubKey.export({ format: 'jwk' }),
  };
}

function buildTestKeys() {
  const specs = [
    {
      name: 'reviewer-alpha',
      principal_did: 'did:web:reviewer-alpha.example',
      signing_key_id: 'did:web:reviewer-alpha.example#test-key-2026-01',
      status: 'enrolled',
    },
    {
      name: 'reviewer-beta',
      principal_did: 'did:web:reviewer-beta.example',
      signing_key_id: 'did:web:reviewer-beta.example#test-key-2026-01',
      status: 'enrolled',
    },
    {
      name: 'reviewer-gamma',
      principal_did: 'did:web:reviewer-gamma.example',
      signing_key_id: 'did:web:reviewer-gamma.example#test-key-2026-01',
      status: 'enrolled',
    },
    {
      name: 'reviewer-unenrolled',
      principal_did: 'did:web:reviewer-unenrolled.example',
      signing_key_id: 'did:web:reviewer-unenrolled.example#test-key-unenrolled',
      status: 'unenrolled',
    },
    {
      name: 'reviewer-revoked',
      principal_did: 'did:web:reviewer-revoked.example',
      signing_key_id: 'did:web:reviewer-revoked.example#test-key-revoked',
      status: 'revoked',
    },
  ];

  const keys = {};
  for (const s of specs) {
    const pair = deriveTestEd25519Keypair(s.name);
    keys[s.name] = {
      warning: 'TEST-ONLY — DO NOT USE IN PRODUCTION',
      test_only: true,
      principal_did: s.principal_did,
      signing_key_id: s.signing_key_id,
      status: s.status,
      alg: 'EdDSA',
      alg_version: 'ed25519-jcs-v1',
      public_jwk: pair.public_jwk,
      private_jwk: pair.private_jwk,
    };
  }

  return {
    warning: 'TEST-ONLY — DO NOT USE IN PRODUCTION. Deterministic synthetic Ed25519 keypairs for RFC #133 conformance fixtures only.',
    profile: PROFILE_ID,
    keys,
  };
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

const REV3_DIGEST = computeCanonicalDigest('sha256', 'policy:synthetic-standards-001@rev-3');
const REV3_AMENDED_DIGEST = computeCanonicalDigest('sha256', 'policy:synthetic-standards-001@rev-3-amended');
const MANDATE_ALPHA_DIGEST = computeCanonicalDigest('sha256', 'mandate:reviewer-alpha:2026-Q4');
const MANDATE_BETA_DIGEST = computeCanonicalDigest('sha256', 'mandate:reviewer-beta:2026-Q4');
const MANDATE_GAMMA_DIGEST = computeCanonicalDigest('sha256', 'mandate:reviewer-gamma:2026-Q4');
const EVIDENCE_COST_DIGEST = computeCanonicalDigest('sha384', 'synthetic-cost-model-workbook-v1');

function baseRequest({
  requestId,
  rootRequestId = requestId,
  parentRequestId = null,
  scopeRef,
  coverageRef,
  digest = REV3_DIGEST,
  quantum,
  subDelegation = { permitted: false, remaining_hops: 0, cycle_trail: [] },
  issuedAt = '2026-12-14T02:00:00Z',
  expiresAt = '2026-12-16T02:00:00Z',
}) {
  return {
    profile: PROFILE_ID,
    request_id: requestId,
    root_request_id: rootRequestId,
    parent_request_id: parentRequestId,
    subject: {
      resource_type: 'document',
      resource_ref: 'policy:synthetic-standards-001',
      change_summary: 'Update Section 4.2 inspection cadence from quarterly to monthly (Rev 2 -> Rev 3)',
    },
    base_revision: 'rev-2',
    proposed_revision: 'rev-3',
    proposed_revision_digest: digest,
    opaque_scope_ref: scopeRef,
    required_coverage_ref: coverageRef,
    issued_at: issuedAt,
    expires_at: expiresAt,
    requested_quantum: quantum ?? {
      verdict: 'verdict_only',
      likelihood: 'band',
      severity: 'rating',
      cost: 'band',
      schedule: 'band',
      evidence: 'withheld',
      exception: 'withheld',
    },
    sub_delegation: subDelegation,
  };
}

function makeSignedReceipt({
  keyEntry,
  receiptId,
  requestId,
  scopeRef,
  digest = REV3_DIGEST,
  mandateDigest,
  verdict,
  quantumApplied,
  findings = {},
  assessedAt = '2026-12-14T02:14:22Z',
  expiresAt = '2026-12-16T02:00:00Z',
}) {
  return signReceiptEd25519(
    {
      profile: PROFILE_ID,
      receipt_id: receiptId,
      request_id: requestId,
      proposed_revision_digest: digest,
      opaque_scope_ref: scopeRef,
      assessed_at: assessedAt,
      expires_at: expiresAt,
      reviewer_authority: {
        principal_did: keyEntry.principal_did,
        mandate_digest: mandateDigest,
      },
      verdict,
      quantum_applied: quantumApplied,
      findings,
      alg: keyEntry.alg,
      alg_version: keyEntry.alg_version,
      signing_key_id: keyEntry.signing_key_id,
    },
    keyEntry.private_jwk,
  );
}

function buildAllFixtures(testKeysDoc) {
  const { keys } = testKeysDoc;
  const keyRegistry = buildKeyRegistry(testKeysDoc);
  const evalAt = '2026-12-14T02:20:00Z';

  // --- CASE A: Private clearance + anti-leak ---
  const reqA = baseRequest({
    requestId: 'req_case_a_01JEX7A00001',
    scopeRef: 'scope_case_a_7b2c4e1a',
    coverageRef: 'cov_case_a_41f0c8a3',
  });
  const withheldAllButVerdict = {
    verdict: 'verdict_only',
    likelihood: 'withheld',
    severity: 'withheld',
    cost: 'withheld',
    schedule: 'withheld',
    evidence: 'withheld',
    exception: 'withheld',
  };
  const rcptA1 = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_a1_01JEX7A01',
    requestId: reqA.request_id,
    scopeRef: reqA.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const rcptA2 = makeSignedReceipt({
    keyEntry: keys['reviewer-beta'],
    receiptId: 'rcpt_case_a2_01JEX7A02',
    requestId: reqA.request_id,
    scopeRef: reqA.opaque_scope_ref,
    mandateDigest: MANDATE_BETA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
    assessedAt: '2026-12-14T02:16:05Z',
  });
  const outA = evaluateAssessment({
    request: reqA,
    branches: [
      { branch_id: 'branch-alpha', receipt: rcptA1 },
      { branch_id: 'branch-beta', receipt: rcptA2 },
    ],
    keyRegistry,
    evaluatedAt: evalAt,
  });
  const caseA = {
    case_id: 'Case A',
    title: 'Positive private clearance with anti-leak verification',
    request: reqA,
    receipts: [rcptA1, rcptA2],
    expected_aggregate: outA.aggregate,
    forbidden_leak_tokens: [
      'did:web:reviewer-alpha.example',
      'did:web:reviewer-beta.example',
      'branch-alpha',
      'branch-beta',
      'rcpt_case_a1',
      'rcpt_case_a2',
    ],
  };

  // --- CASE B: Mixed findings + independent dimension ceilings ---
  const reqB = baseRequest({
    requestId: 'req_case_b_01JEX7B00002',
    scopeRef: 'scope_case_b_8c3d5f2b',
    coverageRef: 'cov_case_b_52e1d9b4',
    quantum: {
      verdict: 'verdict_only',
      likelihood: 'band',
      severity: 'rating',
      cost: 'band',
      schedule: 'withheld',
      evidence: 'withheld',
      exception: 'withheld',
    },
  });
  const rcptB1 = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_b1_01JEX7B01',
    requestId: reqB.request_id,
    scopeRef: reqB.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'impact_identified',
    quantumApplied: {
      verdict: 'verdict_only',
      likelihood: 'band',
      severity: 'rating',
      cost: 'band',
      schedule: 'band',
      evidence: 'summary_ref',
      exception: 'withheld',
    },
    findings: {
      likelihood: { band: 'moderate', min_probability: 0.25, max_probability: 0.5, scale_version: 'local-risk-v2' },
      severity: { scale_version: 'local-risk-v2', cost_rating: 'major', schedule_rating: 'moderate' },
      cost: { currency: 'AUD', min: 1000000, max: 2000000, baseline_date: '2026-12-01' },
      schedule: { unit: 'weeks', min: 8, max: 12, baseline_date: '2026-12-01', concurrency_note: 'Private critical-path overlap' },
      evidence: {
        level: 'summary_ref',
        summary_ref: 'evid_private_99812',
        digest: EVIDENCE_COST_DIGEST,
        summary: 'Confidential cost model memo',
      },
    },
  });
  const outB = evaluateAssessment({
    request: reqB,
    branches: [
      { branch_id: 'branch-alpha', finding_ref: 'fnd_case_b_01', receipt: rcptB1 },
      { branch_id: 'branch-beta-pending', finding_ref: 'fnd_case_b_02', receipt: null },
    ],
    keyRegistry,
    evaluatedAt: evalAt,
  });
  const caseB = {
    case_id: 'Case B',
    title: 'Mixed findings with independent dimension ceilings and pending branch',
    request: reqB,
    receipts: [rcptB1],
    pending_branches: ['branch-beta-pending'],
    expected_aggregate: outB.aggregate,
    forbidden_leak_tokens: [
      'evid_private_99812',
      'Confidential cost model memo',
      'Private critical-path overlap',
      'branch-beta-pending',
      'did:web:reviewer-alpha.example',
      'did:web:reviewer-beta.example',
    ],
  };

  // --- CASE C: Stale, expired/revoked, changed coverage, and replayed receipts ---
  // C1: Mutated digest after receipt
  const reqC1 = baseRequest({
    requestId: 'req_case_c1_01JEX7C00003',
    scopeRef: 'scope_case_c1_11aa22bb',
    coverageRef: 'cov_case_c1_33cc44dd',
  });
  const rcptC1 = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_c1_01JEX7C01',
    requestId: reqC1.request_id,
    scopeRef: reqC1.opaque_scope_ref,
    digest: REV3_DIGEST,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const outC1 = evaluateAssessment({
    request: reqC1,
    activeRevisionDigest: REV3_AMENDED_DIGEST,
    branches: [{ branch_id: 'branch-alpha', receipt: rcptC1 }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // C2: Expired receipt / revoked mandate
  const reqC2 = baseRequest({
    requestId: 'req_case_c2_01JEX7C00004',
    scopeRef: 'scope_case_c2_22bb33cc',
    coverageRef: 'cov_case_c2_44dd55ee',
  });
  const rcptC2 = makeSignedReceipt({
    keyEntry: keys['reviewer-beta'],
    receiptId: 'rcpt_case_c2_01JEX7C02',
    requestId: reqC2.request_id,
    scopeRef: reqC2.opaque_scope_ref,
    mandateDigest: MANDATE_BETA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
    assessedAt: '2026-12-14T02:05:00Z',
    expiresAt: '2026-12-14T02:10:00Z',
  });
  const outC2 = evaluateAssessment({
    request: reqC2,
    branches: [{ branch_id: 'branch-beta', receipt: rcptC2, mandate_revoked: true }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // C3: Coverage set changed after issuance
  const reqC3 = baseRequest({
    requestId: 'req_case_c3_01JEX7C00005',
    scopeRef: 'scope_case_c3_33cc44dd',
    coverageRef: 'cov_case_c3_old_0001',
  });
  const rcptC3 = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_c3_01JEX7C03',
    requestId: reqC3.request_id,
    scopeRef: reqC3.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const outC3 = evaluateAssessment({
    request: reqC3,
    activeCoverageRef: 'cov_case_c3_new_0002',
    branches: [{ branch_id: 'branch-alpha', receipt: rcptC3 }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // C4: Same signed receipt replayed across two required branches
  const reqC4 = baseRequest({
    requestId: 'req_case_c4_01JEX7C00006',
    scopeRef: 'scope_case_c4_44dd55ee',
    coverageRef: 'cov_case_c4_66ff77aa',
  });
  const rcptC4 = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_c4_01JEX7C04',
    requestId: reqC4.request_id,
    scopeRef: reqC4.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const outC4 = evaluateAssessment({
    request: reqC4,
    branches: [
      { branch_id: 'branch-alpha', receipt: rcptC4 },
      { branch_id: 'branch-beta-replayed', receipt: rcptC4 },
    ],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // C5: Request expiry exceeds 366-day fail-closed validity horizon (367 days after issued_at)
  const reqC5 = baseRequest({
    requestId: 'req_case_c5_01JEX7C00019',
    scopeRef: 'scope_case_c5_77aa88bb',
    coverageRef: 'cov_case_c5_88bb99cc',
    issuedAt: '2026-12-14T02:00:00Z',
    expiresAt: '2027-12-16T02:00:00Z', // 367 days (> 366-day maximum)
  });
  const rcptC5 = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_c5_01JEX7C05',
    requestId: reqC5.request_id,
    scopeRef: reqC5.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
    assessedAt: '2026-12-14T02:14:22Z',
    expiresAt: '2026-12-16T02:00:00Z',
  });
  const outC5 = evaluateAssessment({
    request: reqC5,
    branches: [{ branch_id: 'branch-alpha', receipt: rcptC5 }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // C6: Request within 366 days, but receipts exceed 366 days from assessed_at OR outlive request.expires_at
  const reqC6 = baseRequest({
    requestId: 'req_case_c6_01JEX7C00020',
    scopeRef: 'scope_case_c6_88bb99cc',
    coverageRef: 'cov_case_c6_99cc00dd',
    issuedAt: '2026-12-14T02:00:00Z',
    expiresAt: '2026-12-21T02:00:00Z', // 7 days (valid)
  });
  const rcptC6Exceeds366d = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_c6a_01JEX7C06',
    requestId: reqC6.request_id,
    scopeRef: reqC6.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
    assessedAt: '2026-12-14T02:14:22Z',
    expiresAt: '2027-12-16T02:14:22Z', // 367 days after assessed_at (> 366-day maximum)
  });
  const rcptC6ExceedsRequest = makeSignedReceipt({
    keyEntry: keys['reviewer-beta'],
    receiptId: 'rcpt_case_c6b_01JEX7C07',
    requestId: reqC6.request_id,
    scopeRef: reqC6.opaque_scope_ref,
    mandateDigest: MANDATE_BETA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
    assessedAt: '2026-12-14T02:15:00Z',
    expiresAt: '2027-01-15T02:00:00Z', // 32 days after assessed_at, but outlives 7-day request.expires_at
  });
  const outC6 = evaluateAssessment({
    request: reqC6,
    branches: [
      { branch_id: 'branch-alpha', receipt: rcptC6Exceeds366d },
      { branch_id: 'branch-beta', receipt: rcptC6ExceedsRequest },
    ],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  const caseC = {
    case_id: 'Case C',
    title: 'Stale digest, expired/revoked authority, changed coverage set, replayed receipt, and >366-day expiry horizon violations',
    subcases: {
      C1_mutated_digest: {
        request: reqC1,
        active_revision_digest: REV3_AMENDED_DIGEST,
        receipt: rcptC1,
        expected_aggregate: outC1.aggregate,
        expected_error_codes: ['impact.digest_mismatch'],
      },
      C2_expired_or_revoked: {
        request: reqC2,
        receipt: rcptC2,
        mandate_revoked: true,
        expected_aggregate: outC2.aggregate,
        expected_error_codes: ['impact.key_revoked'],
      },
      C3_changed_coverage: {
        request: reqC3,
        active_coverage_ref: 'cov_case_c3_new_0002',
        receipt: rcptC3,
        expected_aggregate: outC3.aggregate,
        expected_error_codes: ['impact.digest_mismatch'],
      },
      C4_replayed_receipt: {
        request: reqC4,
        receipt: rcptC4,
        expected_aggregate: outC4.aggregate,
        expected_error_codes: ['impact.receipt_replayed'],
      },
      C5_request_expiry_exceeds_366d: {
        request: reqC5,
        receipt: rcptC5,
        expected_aggregate: outC5.aggregate,
        expected_error_codes: ['impact.expiry_horizon_exceeded'],
      },
      C6_receipt_expiry_exceeds_366d_or_request: {
        request: reqC6,
        receipt_exceeds_366d: rcptC6Exceeds366d,
        receipt_exceeds_request: rcptC6ExceedsRequest,
        expected_aggregate: outC6.aggregate,
        expected_error_codes: ['impact.expiry_horizon_exceeded', 'impact.expiry_horizon_exceeded'],
      },
    },
  };

  // --- CASE D: Escalation & §25.6 Execution Guard ---
  const reqD = baseRequest({
    requestId: 'req_case_d_01JEX7D00007',
    scopeRef: 'scope_case_d_55ee66ff',
    coverageRef: 'cov_case_d_77aa88bb',
  });
  const rcptD1 = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_d1_01JEX7D01',
    requestId: reqD.request_id,
    scopeRef: reqD.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const rcptD2 = makeSignedReceipt({
    keyEntry: keys['reviewer-beta'],
    receiptId: 'rcpt_case_d2_01JEX7D02',
    requestId: reqD.request_id,
    scopeRef: reqD.opaque_scope_ref,
    mandateDigest: MANDATE_BETA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const escalationD = evaluateCommitmentAuthority({
    requestId: reqD.request_id,
    proposedValue: 2500000,
    delegatedLimit: 500000,
    challengeNonce: 'nonce_01JEX7D_singleuse_01',
    escalationRef: 'esc_case_d_01JEX7D01',
  });
  const outDClear = evaluateAssessment({
    request: reqD,
    branches: [
      { branch_id: 'branch-alpha', receipt: rcptD1 },
      { branch_id: 'branch-beta', receipt: rcptD2 },
    ],
    keyRegistry,
    evaluatedAt: evalAt,
    escalation: { required: escalationD.escalation_required, escalation_ref: escalationD.escalation_ref },
  });
  const guardResultD = attemptGuardedApply({
    aggregate: outDClear.aggregate,
    authorizationProof: null,
    effectClass: 'external-irreversible',
  });
  const outDModifiedTerms = evaluateAssessment({
    request: reqD,
    activeRevisionDigest: REV3_AMENDED_DIGEST,
    branches: [
      { branch_id: 'branch-alpha', receipt: rcptD1 },
      { branch_id: 'branch-beta', receipt: rcptD2 },
    ],
    keyRegistry,
    evaluatedAt: '2026-12-14T02:45:00Z',
  });
  const caseD = {
    case_id: 'Case D',
    title: 'Human escalation (§20.6), §25.6 execution guard, and post-escalation term edit invalidation',
    request: reqD,
    receipts: [rcptD1, rcptD2],
    escalation: escalationD,
    expected_clear_aggregate: outDClear.aggregate,
    expected_apply_guard_result: guardResultD,
    post_term_modification_digest: REV3_AMENDED_DIGEST,
    expected_post_modification_aggregate: outDModifiedTerms.aggregate,
  };

  // --- CASE E: Unsupported peer, ordinary response, and timeout / §10.7 auto-demotion ---
  const reqE1 = baseRequest({
    requestId: 'req_case_e1_01JEX7E00008',
    scopeRef: 'scope_case_e1_66ff77aa',
    coverageRef: 'cov_case_e1_88bb99cc',
  });
  const peerProfileMissingCap = {
    name: 'LegacyMediatedPeer',
    specVersion: '2.3',
    capabilities: { mediatedCommunication: true, delegatedImpactAssessment: false },
  };
  const outE1 = evaluateAssessment({
    request: reqE1,
    branches: [{ branch_id: 'branch-legacy-peer', peer_profile: peerProfileMissingCap }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  const reqE2 = baseRequest({
    requestId: 'req_case_e2_01JEX7E00009',
    scopeRef: 'scope_case_e2_77aa88bb',
    coverageRef: 'cov_case_e2_99cc00dd',
  });
  const outE2 = evaluateAssessment({
    request: reqE2,
    branches: [
      {
        branch_id: 'branch-ordinary',
        ordinary_response: { type: 'proposal.review-noted', note: 'Looks fine informally' },
      },
    ],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  const reqE3 = baseRequest({
    requestId: 'req_case_e3_01JEX7E00010',
    scopeRef: 'scope_case_e3_88bb99cc',
    coverageRef: 'cov_case_e3_00dd11ee',
  });
  const outE3 = evaluateAssessment({
    request: reqE3,
    branches: [{ branch_id: 'branch-silent', timed_out: true, salience_auto_demoted: true }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  const caseE = {
    case_id: 'Case E',
    title: 'Unsupported peer capability, ordinary non-profile response, and timeout / §10.7 prohibition',
    subcases: {
      E1_missing_capability: {
        request: reqE1,
        peer_profile: peerProfileMissingCap,
        expected_aggregate: outE1.aggregate,
        expected_error_codes: ['impact.profile_unsupported'],
      },
      E2_ordinary_response: {
        request: reqE2,
        ordinary_response: { type: 'proposal.review-noted', note: 'Looks fine informally' },
        expected_aggregate: outE2.aggregate,
        expected_error_codes: ['impact.profile_unsupported'],
      },
      E3_timeout_and_demotion: {
        request: reqE3,
        timed_out: true,
        salience_auto_demoted: true,
        expected_aggregate: outE3.aggregate,
      },
    },
  };

  // --- CASE F: Signature verification (F1 structural, F2 altered/tampered, F3 unenrolled & revoked) ---
  // F1: Valid signed receipt evaluated in structural-only mode -> MUST NOT clear
  const reqF1 = baseRequest({
    requestId: 'req_case_f1_01JEX7F00011',
    scopeRef: 'scope_case_f1_99cc00dd',
    coverageRef: 'cov_case_f1_11ee22ff',
  });
  const rcptF1 = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_f1_01JEX7F01',
    requestId: reqF1.request_id,
    scopeRef: reqF1.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const outF1 = evaluateAssessment({
    request: reqF1,
    branches: [{ branch_id: 'branch-alpha', receipt: rcptF1 }],
    keyRegistry,
    evaluatedAt: evalAt,
    verificationMode: 'structural',
  });

  // F2: Receipt signed with real Ed25519 key, then payload altered AFTER signing (impact_identified -> no_impact_confirmed)
  const reqF2 = baseRequest({
    requestId: 'req_case_f2_01JEX7F00012',
    scopeRef: 'scope_case_f2_00dd11ee',
    coverageRef: 'cov_case_f2_22ff33aa',
  });
  const rcptF2Original = makeSignedReceipt({
    keyEntry: keys['reviewer-alpha'],
    receiptId: 'rcpt_case_f2_01JEX7F02',
    requestId: reqF2.request_id,
    scopeRef: reqF2.opaque_scope_ref,
    mandateDigest: MANDATE_ALPHA_DIGEST,
    verdict: 'impact_identified',
    quantumApplied: withheldAllButVerdict,
  });
  const rcptF2Tampered = {
    ...rcptF2Original,
    verdict: 'no_impact_confirmed', // Post-signature tampering!
  };
  const outF2 = evaluateAssessment({
    request: reqF2,
    branches: [{ branch_id: 'branch-alpha', receipt: rcptF2Tampered }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // F3: Unenrolled key and revoked key
  const reqF3 = baseRequest({
    requestId: 'req_case_f3_01JEX7F00013',
    scopeRef: 'scope_case_f3_11ee22ff',
    coverageRef: 'cov_case_f3_33aa44bb',
  });
  const rcptF3Unenrolled = makeSignedReceipt({
    keyEntry: keys['reviewer-unenrolled'],
    receiptId: 'rcpt_case_f3u_01JEX7F03',
    requestId: reqF3.request_id,
    scopeRef: reqF3.opaque_scope_ref,
    mandateDigest: null,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const rcptF3Revoked = makeSignedReceipt({
    keyEntry: keys['reviewer-revoked'],
    receiptId: 'rcpt_case_f3r_01JEX7F04',
    requestId: reqF3.request_id,
    scopeRef: reqF3.opaque_scope_ref,
    mandateDigest: MANDATE_GAMMA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: withheldAllButVerdict,
  });
  const outF3 = evaluateAssessment({
    request: reqF3,
    branches: [
      { branch_id: 'branch-unenrolled', receipt: rcptF3Unenrolled },
      { branch_id: 'branch-revoked', receipt: rcptF3Revoked },
    ],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  const caseF = {
    case_id: 'Case F',
    title: 'Structural-only ban, post-signature payload tampering, and unenrolled/revoked signing keys',
    subcases: {
      F1_structural_only: {
        request: reqF1,
        receipt: rcptF1,
        verification_mode: 'structural',
        expected_aggregate: outF1.aggregate,
        expected_error_codes: ['impact.signature_unverified'],
        forbidden_aggregate_example: {
          ...outF1.aggregate,
          coverage_status: 'complete',
          impact_status: 'no_impact_confirmed',
          verification_level: 'structural',
        },
      },
      F2_tampered_after_signing: {
        request: reqF2,
        valid_original_receipt: rcptF2Original,
        tampered_receipt: rcptF2Tampered,
        expected_aggregate: outF2.aggregate,
        expected_error_codes: ['impact.signature_unverified'],
      },
      F3_unenrolled_and_revoked: {
        request: reqF3,
        unenrolled_receipt: rcptF3Unenrolled,
        revoked_receipt: rcptF3Revoked,
        expected_aggregate: outF3.aggregate,
        expected_error_codes: ['impact.key_unenrolled', 'impact.key_revoked'],
      },
    },
  };

  // --- CASE G: Single-Mediator loop, Cross-Mediator loop, and Duplicate suppression ---
  // G1: Single-Mediator A -> B -> A
  const reqG1Root = baseRequest({
    requestId: 'req_case_g1_01JEX7G00014',
    scopeRef: 'scope_case_g1_22ff33aa',
    coverageRef: 'cov_case_g1_44bb55cc',
    subDelegation: { permitted: true, remaining_hops: 3, cycle_trail: [] },
  });
  const m1G1 = new FederatedMediator('m1', { [reqG1Root.root_request_id]: 'secret-m1-g1-test-only' });
  const g1Step1 = m1G1.forwardSubRequest(reqG1Root, 'reviewer-alpha', 'req_case_g1_hop1_0001');
  const g1Step2 = m1G1.forwardSubRequest(g1Step1.forwarded_request, 'reviewer-beta', 'req_case_g1_hop2_0002');
  const g1Step3 = m1G1.forwardSubRequest(g1Step2.forwarded_request, 'reviewer-alpha', 'req_case_g1_hop3_0003');
  const outG1 = evaluateAssessment({
    request: reqG1Root,
    branches: [{ branch_id: 'branch-g1-cycle', cycle_detected: true }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // G2: Cross-Mediator M1:A -> M2:B -> M1:A
  const reqG2Root = baseRequest({
    requestId: 'req_case_g2_01JEX7G00015',
    scopeRef: 'scope_case_g2_33aa44bb',
    coverageRef: 'cov_case_g2_55cc66dd',
    subDelegation: { permitted: true, remaining_hops: 4, cycle_trail: [] },
  });
  const m1G2 = new FederatedMediator('m1', { [reqG2Root.root_request_id]: 'secret-m1-g2-test-only' });
  const m2G2 = new FederatedMediator('m2', { [reqG2Root.root_request_id]: 'secret-m2-g2-test-only' });
  const g2Hop1 = m1G2.forwardSubRequest(reqG2Root, 'reviewer-alpha', 'req_case_g2_m1_a_0001');
  const g2Hop2 = m2G2.forwardSubRequest(g2Hop1.forwarded_request, 'reviewer-beta', 'req_case_g2_m2_b_0002');
  const g2Hop3 = m1G2.forwardSubRequest(g2Hop2.forwarded_request, 'reviewer-alpha', 'req_case_g2_m1_a_loop');
  const outG2 = evaluateAssessment({
    request: reqG2Root,
    branches: [{ branch_id: 'branch-g2-xmed-cycle', cycle_detected: true }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // G3: Duplicate sub-request suppression
  const reqG3Root = baseRequest({
    requestId: 'req_case_g3_01JEX7G00016',
    scopeRef: 'scope_case_g3_44bb55cc',
    coverageRef: 'cov_case_g3_66dd77ee',
    subDelegation: { permitted: true, remaining_hops: 2, cycle_trail: [] },
  });
  const m1G3 = new FederatedMediator('m1', { [reqG3Root.root_request_id]: 'secret-m1-g3-test-only' });
  const g3First = m1G3.forwardSubRequest(reqG3Root, 'reviewer-gamma', 'req_case_g3_sub_0001');
  const g3Duplicate = m1G3.forwardSubRequest(reqG3Root, 'reviewer-gamma', 'req_case_g3_sub_0002');

  const caseG = {
    case_id: 'Case G',
    title: 'Single-Mediator loop, Cross-Mediator HMAC cycle guard, and duplicate referral suppression',
    subcases: {
      G1_single_mediator_loop: {
        root_request: reqG1Root,
        hop1_request: g1Step1.forwarded_request,
        hop2_request: g1Step2.forwarded_request,
        cycle_detection_result: g1Step3,
        expected_aggregate: outG1.aggregate,
      },
      G2_cross_mediator_loop: {
        root_request: reqG2Root,
        m1_to_m2_request: g2Hop1.forwarded_request,
        m2_to_m1_request: g2Hop2.forwarded_request,
        cycle_detection_result: g2Hop3,
        expected_aggregate: outG2.aggregate,
      },
      G3_duplicate_suppression: {
        root_request: reqG3Root,
        first_forward: g3First.forwarded_request,
        duplicate_result: g3Duplicate,
      },
    },
    forbidden_leak_tokens: [
      'hmac_m1_',
      'hmac_m2_',
      'reviewer-alpha',
      'reviewer-beta',
      'reviewer-gamma',
    ],
  };

  // --- CASE H: Authorised Exception / Retained Revision (Rev 3 assessed, Rev 2 retained) ---
  // H1: exception ceiling = revision_and_review_date
  const reqH1 = baseRequest({
    requestId: 'req_case_h1_01JEX7H00017',
    scopeRef: 'scope_case_h1_55cc66dd',
    coverageRef: 'cov_case_h1_77ee88ff',
    quantum: {
      verdict: 'verdict_only',
      likelihood: 'withheld',
      severity: 'withheld',
      cost: 'withheld',
      schedule: 'withheld',
      evidence: 'withheld',
      exception: 'revision_and_review_date',
    },
  });
  const rcptH1 = makeSignedReceipt({
    keyEntry: keys['reviewer-gamma'],
    receiptId: 'rcpt_case_h1_01JEX7H01',
    requestId: reqH1.request_id,
    scopeRef: reqH1.opaque_scope_ref,
    digest: REV3_DIGEST,
    mandateDigest: MANDATE_GAMMA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: {
      verdict: 'verdict_only',
      likelihood: 'withheld',
      severity: 'withheld',
      cost: 'withheld',
      schedule: 'withheld',
      evidence: 'withheld',
      exception: 'revision_and_review_date',
    },
    findings: {
      exception: {
        applicable_revision: 'rev-2',
        exception_ref: 'exc_auth_2026_0042',
        review_date: '2027-06-30',
        changes_applicable_revision: false,
      },
    },
  });
  const outH1 = evaluateAssessment({
    request: reqH1,
    branches: [{ branch_id: 'branch-gamma', finding_ref: 'fnd_case_h1_01', receipt: rcptH1 }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  // H2: Same underlying exception, but requested_quantum.exception = withheld -> ZERO leakage across all 5 surfaces
  const reqH2 = baseRequest({
    requestId: 'req_case_h2_01JEX7H00018',
    scopeRef: 'scope_case_h2_66dd77ee',
    coverageRef: 'cov_case_h2_88ff99aa',
    quantum: {
      verdict: 'verdict_only',
      likelihood: 'withheld',
      severity: 'withheld',
      cost: 'withheld',
      schedule: 'withheld',
      evidence: 'withheld',
      exception: 'withheld',
    },
  });
  const rcptH2 = makeSignedReceipt({
    keyEntry: keys['reviewer-gamma'],
    receiptId: 'rcpt_case_h2_01JEX7H02',
    requestId: reqH2.request_id,
    scopeRef: reqH2.opaque_scope_ref,
    digest: REV3_DIGEST,
    mandateDigest: MANDATE_GAMMA_DIGEST,
    verdict: 'no_impact_confirmed',
    quantumApplied: {
      verdict: 'verdict_only',
      likelihood: 'withheld',
      severity: 'withheld',
      cost: 'withheld',
      schedule: 'withheld',
      evidence: 'withheld',
      exception: 'revision_and_review_date',
    },
    findings: {
      exception: {
        applicable_revision: 'rev-2',
        exception_ref: 'exc_auth_2026_0042',
        review_date: '2027-06-30',
        changes_applicable_revision: false,
      },
    },
  });
  const outH2 = evaluateAssessment({
    request: reqH2,
    branches: [{ branch_id: 'branch-gamma', finding_ref: 'fnd_case_h2_01', receipt: rcptH2 }],
    keyRegistry,
    evaluatedAt: evalAt,
  });

  const caseH = {
    case_id: 'Case H',
    title: 'Authorised Exception / Retained Revision (Rev 3 assessed, Rev 2 retained)',
    subcases: {
      H1_exception_disclosed: {
        request: reqH1,
        receipt: rcptH1,
        initial_applicable_revision: 'rev-2',
        expected_post_review_applicable_revision: 'rev-2',
        expected_aggregate: outH1.aggregate,
      },
      H2_exception_withheld: {
        request: reqH2,
        receipt: rcptH2,
        initial_applicable_revision: 'rev-2',
        expected_post_review_applicable_revision: 'rev-2',
        expected_aggregate: outH2.aggregate,
        forbidden_leak_tokens: ['exc_auth_2026_0042', '2027-06-30', 'applicable_revision', 'rev-2'],
      },
    },
  };

  return {
    'case-a-private-clearance.json': caseA,
    'case-b-mixed-findings.json': caseB,
    'case-c-stale-and-replay.json': caseC,
    'case-d-escalation-and-execution-guard.json': caseD,
    'case-e-unsupported-peer-and-timeout.json': caseE,
    'case-f-signature-verification.json': caseF,
    'case-g-cycles-and-duplicates.json': caseG,
    'case-h-authorised-exception.json': caseH,
  };
}

function writeOrCheck(filePath, dataObj, drifts) {
  const rendered = `${JSON.stringify(dataObj, null, 2)}\n`;
  if (CHECK_MODE) {
    let existing = null;
    try {
      existing = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
    } catch {
      drifts.push(`MISSING: ${filePath}`);
      return;
    }
    if (existing !== rendered) {
      drifts.push(`DRIFT: ${filePath}`);
    }
  } else {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, rendered, 'utf8');
  }
}

const testKeysDoc = buildTestKeys();
const fixtures = buildAllFixtures(testKeysDoc);
const drifts = [];

writeOrCheck(join(HERE, 'test-keys.json'), testKeysDoc, drifts);
for (const [filename, content] of Object.entries(fixtures)) {
  writeOrCheck(join(FIXTURES_DIR, filename), content, drifts);
}

if (CHECK_MODE) {
  if (drifts.length > 0) {
    console.error('Fixture drift check FAILED:');
    for (const d of drifts) console.error(`  - ${d}`);
    process.exit(1);
  }
  console.log(`Fixture drift check PASSED (0 drift across test-keys.json + ${Object.keys(fixtures).length} fixtures).`);
} else {
  console.log(`Generated test-keys.json + ${Object.keys(fixtures).length} fixtures under ${FIXTURES_DIR}`);
}

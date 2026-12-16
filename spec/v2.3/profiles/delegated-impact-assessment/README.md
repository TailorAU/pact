# Delegated Impact Assessment Profile — Reference Fixtures & Test Suite (Draft)

> **Status:** Draft optional `v2.3` profile artifacts for RFC #133 (maintainer working direction **1A, 2A, 3A, 4A**).
> **Warning:** All keypairs in [`test-keys.json`](./test-keys.json) are deterministic **TEST-ONLY** Ed25519 keys derived from synthetic seeds. **DO NOT USE IN PRODUCTION.**

---

## Contents

| File | Purpose |
| --- | --- |
| [`../delegated-impact-assessment.md`](../delegated-impact-assessment.md) | Draft normative profile specification (1A, 2A, 3A, 4A, Inference & Privacy Table, Authorised Exception). |
| [`test-keys.json`](./test-keys.json) | Deterministic **TEST-ONLY** Ed25519 keypairs (`reviewer-alpha`, `reviewer-beta`, `reviewer-gamma`, `reviewer-unenrolled`, `reviewer-revoked`). |
| [`canonical-jcs.mjs`](./canonical-jcs.mjs) | Zero-dependency Node ESM RFC 8785 (JCS) serializer and canonical lowercase-hex digest helper. |
| [`reference-mediator.mjs`](./reference-mediator.mjs) | Zero-dependency Node ESM Ed25519 receipt verifier, separate dispatch/return checks, multi-surface Impact Quantum redactor, fail-closed `366`-day validity horizon guard, cross-Mediator HMAC `cycle_trail` guard, and Case F / Case H enforcement. |
| [`generate-fixtures.mjs`](./generate-fixtures.mjs) | Reproducible fixture generator with `--check` zero-drift verification. |
| [`test-impact-profile.mjs`](./test-impact-profile.mjs) | Automated JSON Schema 2020-12 (AJV) + real Ed25519 + Cases A–H runtime test runner. |
| `fixtures/case-*.json` | Committed synthetic fixtures covering Cases A–H with unique `request_id` per case/sub-case and real Ed25519 JCS signatures. |

---

## Quick Start for Prototype & Engine Teams

Prerequisites: Node.js 20+ and AJV draft-2020 (`ajv` + `ajv-formats`, available via `npm --prefix globe ci` or `npm install -g ajv ajv-formats`).

1. **Validate all `v2.3` schemas with AJV draft-2020:**

   ```bash
   for s in spec/v2.3/schemas/impact-assessment-*.json; do
     ajv compile -s "$s" --spec=draft2020 -c ajv-formats
   done
   ```

2. **Verify zero fixture drift:**

   ```bash
   node spec/v2.3/profiles/delegated-impact-assessment/generate-fixtures.mjs --check
   ```

3. **Run the full Case A–H + schema-rejection + anti-leak test suite:**

   ```bash
   node spec/v2.3/profiles/delegated-impact-assessment/test-impact-profile.mjs
   ```

4. **Regenerate fixtures (if schema or test cases evolve during RFC comment review):**

   ```bash
   node spec/v2.3/profiles/delegated-impact-assessment/generate-fixtures.mjs
   ```

---

## Fixture Matrix (Cases A–H)

| Fixture | Cases Covered |
| --- | --- |
| [`fixtures/case-a-private-clearance.json`](./fixtures/case-a-private-clearance.json) | Case A — Positive private clearance (`no_impact_confirmed` + `complete` + `cryptographic`) + 5-surface anti-leak check. |
| [`fixtures/case-b-mixed-findings.json`](./fixtures/case-b-mixed-findings.json) | Case B — Mixed findings (`impact_identified` + `incomplete`), independent per-dimension ceilings (`cost` band allowed; `schedule`/`evidence` withheld). |
| [`fixtures/case-c-stale-and-replay.json`](./fixtures/case-c-stale-and-replay.json) | Case C1–C6 — Mutated revision digest, expired/revoked authority, changed coverage set, replayed receipt across branches, and `>366`-day request/receipt expiry horizon violations. |
| [`fixtures/case-d-escalation-and-execution-guard.json`](./fixtures/case-d-escalation-and-execution-guard.json) | Case D — `§20.6` commitment-authority escalation (`challenge_nonce`), `§25.6` `AwaitingAttestation` execution guard, and post-decision term-edit invalidation. |
| [`fixtures/case-e-unsupported-peer-and-timeout.json`](./fixtures/case-e-unsupported-peer-and-timeout.json) | Case E1–E3 — Missing `delegatedImpactAssessment` capability, ordinary `proposal.review-noted` response, and timeout / `§10.7` demotion prohibition. |
| [`fixtures/case-f-signature-verification.json`](./fixtures/case-f-signature-verification.json) | Case F1–F3 — Structural-only ban (schema + runtime), post-signature payload tampering, and unenrolled/revoked signing keys. |
| [`fixtures/case-g-cycles-and-duplicates.json`](./fixtures/case-g-cycles-and-duplicates.json) | Case G1–G3 — Single-Mediator loop (`A->B->A`), cross-Mediator HMAC loop (`M1:A->M2:B->M1:A`), and duplicate sub-request coalescing. |
| [`fixtures/case-h-authorised-exception.json`](./fixtures/case-h-authorised-exception.json) | Case H1–H2 — Rev 3 assessed while retaining `applicable_revision: "rev-2"` (`changes_applicable_revision: false`) under `revision_and_review_date` vs. `withheld` zero-leak verification. |

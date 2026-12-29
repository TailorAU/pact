# PACT v2.3 Optional Profile: Delegated Impact Assessment Across Confidential Boundaries (Draft)

> **Status:** Draft optional profile (`v2.3-draft`, tracking RFC #133, maintainer working direction **1A, 2A, 3A, 4A**).
> **Governance notice:** The public comment window for RFC #133 remains open through **28 December 2026 at 23:59 UTC** (`GOVERNANCE.md` §1(3)). This profile is subject to revision prior to final maintainer sign-off and does not modify frozen `spec/v2.2/` or earlier versions.
> **Non-goal (Post-Quantum Cryptography):** This profile makes **no post-quantum or quantum-safe claim**. It applies Phase 0 crypto-agility hygiene (explicit `alg`, `alg_version`, and prefixed lowercase-hex digests inside RFC 8785 JCS signed receipts) while post-quantum signature suites and hybrid PQ TLS migration are tracked separately in RFC #132.

---

## 1. Purpose and Scope

This optional profile of PACT Mediated Queries (`§13.5.2`) standardises the minimum trust-bearing contract needed for two or more independent PACT implementations to ask and answer:

> *"Does this exact revision affect anything you are responsible for?"*

so a reviewer can confirm no impact — or return a strictly bounded impact finding — **without exposing confidential records, internal dependency lists, private reviewer identities, or local calculation models**.

**Normative scope boundary:**

- **Standardised here:** capability advertisement, exact revision and opaque scope binding, separate outbound dispatch vs. inbound return authorisation checks, per-dimension disclosure ceilings (**Impact Quantum**), orthogonal `impact_status × coverage_status` aggregation, cross-Mediator cycle and duplicate guards, Case F cryptographic verification enforcement, Authorised Exception / retained-revision semantics, and unconditional separation from execution approval (`§25.6`).
- **Strictly product-local:** internal risk matrices, document retrieval pipelines, LLM or deterministic evaluation logic, private evidence stores, and user interfaces.

---

## 2. Profile Packaging and Capability Discovery (Direction 1A)

Implementations supporting this profile MUST advertise it as an **optional** boolean capability in `/.well-known/pact.json` (`§15.1`):

```json
{
  "capabilities": {
    "mediatedCommunication": true,
    "delegatedImpactAssessment": true
  }
}
```

**Normative rules:**

1. `capabilities.delegatedImpactAssessment: true` **MUST** require `capabilities.mediatedCommunication: true`. Advertising `delegatedImpactAssessment: true` while `mediatedCommunication` is `false` or absent is a conformance violation.
2. All request, receipt, and aggregate payloads under this profile carry `"profile": "pact.mediated.impact-assessment/v0.1"`.
3. **Fail-closed handling of unsupported peers (Case E):**
   - If a required peer or downstream Mediator does not advertise `capabilities.delegatedImpactAssessment: true`, the Mediator **MUST NOT** silently downgrade the check to an ordinary `query.respond` or `proposal.review-noted`.
   - The affected branch **MUST** remain `unconfirmed`, overall `coverage_status` **MUST** remain `unconfirmed` or `incomplete`, and the Mediator SHOULD surface authorised manual escalation (`escalation_required: true`).
4. **Prohibition on silence-based clearance (`§10.7` override):**
   - Silence, TTL expiry, refusal, key revocation, or `§10.7` salience auto-demotion after `abstention_ttl` **MUST NEVER** clear a required branch or contribute to `no_impact_confirmed` or `coverage_status: "complete"`.

---

## 3. Wire Contract and Hardened Schemas

Three JSON Schema 2020-12 definitions live in [`spec/v2.3/schemas/`](../schemas/):

| Schema | Carrier | Purpose |
| --- | --- | --- |
| [`impact-assessment-request.json`](../schemas/impact-assessment-request.json) | `query.submit` / `query.route` (`§13.5.2`) | Binds `(request_id, root_request_id, subject, base_revision, proposed_revision_digest, opaque_scope_ref, required_coverage_ref, issued_at, expires_at, requested_quantum, sub_delegation)`. |
| [`impact-assessment-receipt.json`](../schemas/impact-assessment-receipt.json) | `query.respond` (`§13.5.2`) | Reviewer's JCS-signed finding binding `(receipt_id, request_id, proposed_revision_digest, opaque_scope_ref, assessed_at, expires_at, reviewer_authority, verdict, quantum_applied, findings, alg, alg_version, signing_key_id)` under `signature`. |
| [`impact-assessment-aggregate.json`](../schemas/impact-assessment-aggregate.json) | `query.answer` (`§13.5.2`) | Mediated two-axis aggregate (`impact_status × coverage_status`), explicit `verification_level`, `authorises_execution: false`, and redacted `permitted_findings[]`. |

### 3.1 Aligned Identifiers and Single Canonical Digest Encoding (Direction 4A)

Across all three schemas:

- **Identifiers** (`request_id`, `root_request_id`, `parent_request_id`, `receipt_id`, `opaque_scope_ref`, `required_coverage_ref`, `finding_ref`, `escalation_ref`, `exception_ref`) MUST satisfy `minLength: 8`, `maxLength: 128`, and `pattern: "^[A-Za-z0-9._:-]+$"`.
- **Canonical digests** (`proposed_revision_digest`, `reviewer_authority.mandate_digest`, and `findings.evidence.digest`) MUST use a single canonical **lowercase hexadecimal** encoding with exact per-algorithm byte length:
  - `^sha256:[0-9a-f]{64}$` (32 bytes)
  - `^sha384:[0-9a-f]{96}$` (48 bytes)
  - `^sha3-256:[0-9a-f]{64}$` (32 bytes)
- Uppercase hex, base64url digests, unprefixed hashes, and truncated or over-length digests **MUST** be rejected at schema validation and runtime.

### 3.2 Closed Nested `findings` Schemas

Both `impact-assessment-receipt.json` (`findings`) and `impact-assessment-aggregate.json` (`permitted_findings[]`) enforce `additionalProperties: false` at the top level and on every nested dimension:

- `likelihood`: `band` (`band`, optional `min_probability`, `max_probability`, `scale_version`) **or** `exact` (`probability`, optional `scale_version`).
- `severity`: `scale_version` plus at least one of `cost_rating` or `schedule_rating`.
- `cost`: `band` (`currency` ISO-4217 `^[A-Z]{3}$`, `min`, `max`, `baseline_date`) **or** `exact` (`currency`, `value`, `baseline_date`).
- `schedule`: `band` (`unit` in `hours|days|weeks|months`, `min`, `max`, `baseline_date`, optional `concurrency_note`) **or** `exact` (`unit`, `value`, `baseline_date`, optional `concurrency_note`). Concurrent delays **MUST NOT** be naively summed across branches.
- `evidence`: `summary_ref` (`level: "summary_ref"`, `summary_ref`, canonical `digest`, optional `summary`) **or** `full` (`level: "full"`, canonical `digest`, `content_type`, `payload`, optional `summary_ref`).
- `exception`: `applicable_revision`, optional `exception_ref`, optional `review_date` (`YYYY-MM-DD`), and `changes_applicable_revision: false` (const).

---

## 4. Separate Dispatch/Return Authorisation and Per-Dimension Impact Quantum

### 4.1 Independent Dispatch and Return Checks

The Mediator **MUST** enforce authorisation twice as distinct checks:

1. **Outbound Dispatch Check:** Before routing a request (`query.route`) to a reviewer or downstream Mediator, verify that the requester is authorised to disclose `subject`, `base_revision`, `proposed_revision_digest`, and `opaque_scope_ref` to that target.
2. **Inbound Return Check:** Before incorporating a reviewer's receipt into an aggregate (`query.answer`), verify independently that the reviewer's response is permitted to cross back to the requester under both the requester's `requested_quantum` and the reviewer's / Mediator's outbound disclosure policy.

The effective ceiling for every dimension is the **stricter** (lower) of `requested_quantum`, `quantum_applied`, and Mediator policy. A responder or Mediator MAY return less detail than requested, **never more**.

### 4.2 Independent Impact Quantum Dimensions

Impact Quantum ceilings are independent of the single linear `§10.3` disclosure ladder:

| Dimension | Allowed Ceilings | Behaviour When Restricted |
| --- | --- | --- |
| `verdict` | `withheld` \| `verdict_only` | When `withheld`, `verdict` MUST be `unconfirmed` without disclosing why or confirming a protected party exists. |
| `likelihood` | `withheld` \| `band` \| `exact` | `withheld` omits `likelihood`; `band` forbids `probability`. |
| `severity` | `withheld` \| `rating` | `withheld` omits `severity`. |
| `cost` | `withheld` \| `band` \| `exact` | `withheld` omits `cost`; `band` forbids exact `value`. |
| `schedule` | `withheld` \| `band` \| `exact` | `withheld` omits `schedule`; `band` forbids exact `value`. |
| `evidence` | `withheld` \| `summary_ref` \| `full` | `withheld` omits `evidence`; `summary_ref` forbids inline `payload`. Raw evidence remains local by default. |
| `exception` | `withheld` \| `revision_only` \| `revision_and_review_date` | `withheld` omits `exception`; `revision_only` omits `review_date`; `revision_and_review_date` permits `applicable_revision`, optional `exception_ref`, and `review_date`. |

### 4.3 Mandatory Internal Tri-State and Multi-Surface Runtime Enforcement

1. Implementations **MUST** distinguish **`unknown`**, **`withheld`**, and **`zero`** internally. Neither `unknown` nor `withheld` may ever be coerced to `0` or `no_impact_confirmed`.
2. Mediators **MUST** enforce the effective Impact Quantum ceilings and anti-leak rules uniformly across **all five requester-visible surfaces**:
   - **API answers** (`query.answer` / `impact-assessment-aggregate.json`),
   - **Real-time events** (`§13.7` `OnQueryRouted` and `OnQueryAnswered` — requester-facing events MUST omit `toAgentId`, private reviewer DIDs, `disclosureLevel` hints that reveal withheld dimensions, and branch counts; emit opaque mediation metadata only),
   - **Error responses** (`Appendix A.1` `errors[].metadata` — MUST NOT expose reviewer DIDs, branch counts, cycle participants, or withheld dimension values/reasons),
   - **Requester-visible audit logs**, and
   - **Exports** (JSON/CSV/compliance packs produced for the requester).
3. **Anti-subtraction on aggregates:** Mediators MUST NOT emit summed totals when combining branches would allow the requester to deduce a single withheld branch's value by subtraction, nor sum non-commensurate or concurrent schedule estimates.

---

## 5. Authorised Exception and Retained Revision Semantics

An impact assessment evaluates whether a proposed revision (e.g. `rev-3`, bound by `proposed_revision_digest`) affects a reviewer's responsibilities. In regulated and contractual workflows, a reviewer may assess `rev-3` while continuing to operate under a prior revision (e.g. `rev-2`) pursuant to a formally authorised exception.

**Normative rules:**

1. `proposed_revision_digest` identifies the revision **assessed** (`rev-3`); `findings.exception.applicable_revision` identifies the revision **retained** under the authorised exception (`rev-2`).
2. **Completing an impact assessment NEVER changes `applicable_revision`.** Every `exception` object MUST carry `"changes_applicable_revision": false` (enforced by JSON Schema `const: false` and runtime checks). Changing a party's applicable revision requires a separate authorised governance/contractual action outside this profile.
3. Disclosure of exception existence and review date is gated exclusively by the independent `exception` quantum dimension:
   - `exception: "withheld"` -> omit `findings.exception` completely across answers, events, errors, logs, and exports (zero leakage of `applicable_revision`, `exception_ref`, or `review_date`).
   - `exception: "revision_only"` -> permit `applicable_revision`, optional `exception_ref`, and `changes_applicable_revision: false`; **MUST** strip `review_date`.
   - `exception: "revision_and_review_date"` -> permit `applicable_revision`, optional `exception_ref`, `review_date`, and `changes_applicable_revision: false`.

---

## 6. Cryptographic Binding, Case F Enforcement, and PQ Pointer (Directions 3A & 4A)

### 6.1 RFC 8785 (JCS) Receipt Signing (Direction 4A)

1. A reviewer signs an `impact-assessment-receipt.json` object by removing the `signature` member, serialising the remaining object with **RFC 8785 (JSON Canonicalization Scheme, JCS)** UTF-8 encoding, and signing the canonical bytes with an enrolled verification method from `§20.3` (`EdDSA` / Ed25519 baseline; `ES256` and `ES384` optional; symmetric algorithms MUST be rejected).
2. Because `alg`, `alg_version`, `signing_key_id`, `proposed_revision_digest`, `opaque_scope_ref`, `assessed_at`, `expires_at`, `reviewer_authority`, `verdict`, `quantum_applied`, and `findings` are all inside the JCS canonical payload, any post-signature alteration of payload fields, algorithm metadata, disclosure ceilings, or exception data invalidates the signature.
3. A verified receipt proves **who assessed which exact `(proposed_revision_digest, opaque_scope_ref)` at what time under which authority and quantum**; it does **not** certify factual correctness.
4. **Post-quantum migration:** Post-quantum and hybrid-PQ signature suites (`ML-DSA`, composite transition algorithms) and hybrid PQ TLS key exchange (`X25519MLKEM768`) are tracked in **RFC #132**. This profile makes **zero quantum-safe claim**; carrying explicit `alg`, `alg_version`, and prefixed digests prepares receipts for future Phase 2 migration without wire breaks.

### 6.2 Hard Prohibition on Structural Clearance — Case F (Direction 3A)

Consistent with `§20.5`, verification depth is reported explicitly via `verification_level: "cryptographic" | "structural"`.

**Normative invariant (enforced in BOTH JSON Schema and runtime):**

- `verification_level: "structural"` **MUST NEVER** establish `coverage_status: "complete"` and **MUST NEVER** emit `impact_status: "no_impact_confirmed"`.
- Conversely, `coverage_status: "complete"` or `impact_status: "no_impact_confirmed"` **MUST** require `verification_level: "cryptographic"` across every required branch.
- Receipts whose signature verification is skipped, fails due to post-signing tampering, or references an unenrolled or revoked `signing_key_id` **MUST** fail closed: the Mediator rejects the receipt with typed `A.1` error `impact.signature_unverified` (or `impact.key_revoked` / `impact.key_unenrolled`) and keeps the branch `unconfirmed` (`coverage_status: "incomplete"` or `"unconfirmed"`).

### 6.3 Freshness, Invalidation, and Replay Protection (Case C)

A Mediator MUST reject or invalidate a receipt and transition affected coverage to `stale`, `unconfirmed`, or `incomplete` whenever:

- **C1 (Revision drift):** `receipt.proposed_revision_digest !== request.proposed_revision_digest`,
- **C2 (Expiry or revocation):** `evaluated_at >= receipt.expires_at`, `evaluated_at >= request.expires_at`, or the reviewer's Mandate / `signing_key_id` is expired or revoked,
- **C3 (Coverage set change):** `required_coverage_ref` changes (a new required branch is added or scope narrows/widens),
- **C4 (Replay across branches):** The same `receipt_id` (or identical signed receipt bound to one branch) is replayed to satisfy a second required branch or different `request_id`,
- **C5 (Request expiry horizon violation):** `request.expires_at` is missing, unparseable, not strictly after `request.issued_at`, or exceeds `366 days` (`31,622,400 s`) from `request.issued_at`, or
- **C6 (Receipt expiry horizon violation):** `receipt.expires_at` is missing, unparseable, not strictly after `receipt.assessed_at`, exceeds `366 days` (`31,622,400 s`) from `receipt.assessed_at`, or exceeds `request.expires_at`.

### 6.4 Maximum Validity Horizon (`366 days`, Fail-Closed)

To prohibit perpetual, unbounded, or multi-year impact clearances across confidential boundaries, this profile defines a hard fail-closed maximum validity horizon:

- `MAX_EXPIRY_HORIZON_DAYS = 366` (`31,622,400 seconds` / `31,622,400,000 ms`, leap-year inclusive).

**Normative rules:**

1. `issued_at` (request), `assessed_at` (receipt), `evaluated_at` (aggregate), and `expires_at` **MUST** be present and parseable RFC 3339 UTC timestamps (`Z` or explicit numeric offset). Any missing or unparseable timestamp **MUST** fail closed with `impact.invalid_expiry`.
2. `expires_at` **MUST** be strictly greater than its anchor timestamp:
   - `request.expires_at > request.issued_at`
   - `receipt.expires_at > receipt.assessed_at`
   - `aggregate.expires_at > aggregate.evaluated_at` when active
   Any inverted or zero-length window (`expires_at <= anchor`) **MUST** fail closed with `impact.invalid_expiry`.
3. The validity horizon **MUST NOT** exceed `366 days` (`31,622,400,000 ms`):
   - `request.expires_at - request.issued_at <= 366 days`
   - `receipt.expires_at - receipt.assessed_at <= 366 days`
   - `receipt.expires_at <= request.expires_at` (a receipt **MUST NOT** outlive its governing request)
   - `aggregate.expires_at <= min(request.expires_at, valid_receipt.expires_at)` **AND** `aggregate.expires_at - aggregate.evaluated_at <= 366 days` (Mediators **MUST NEVER** emit an unbounded or perpetual aggregate clearance).
4. Any violation **MUST** fail closed with typed `Appendix A.1` error (`impact.expiry_horizon_exceeded` or `impact.invalid_expiry`) and **MUST NEVER** emit `coverage_status: "complete"` or `impact_status: "no_impact_confirmed"`.

---

## 7. Cross-Mediator Cycles, Duplicate Suppression, and Privacy Model (Direction 2A)

### 7.1 Cross-Mediator Cycle Guard and Duplicate Suppression

When `sub_delegation.permitted === true` and `sub_delegation.remaining_hops > 0`:

1. **Per-root-request Mediator HMAC token:** Each Mediator `M` maintains an ephemeral per-`root_request_id` secret `K_m` (never shared with other Mediators or requesters). Before forwarding a sub-request to a candidate `(reviewer_ref, opaque_scope_ref)`, `M` computes:

   ```text
   tok = "hmac_" + hex(HMAC-SHA256(K_m, root_request_id + "|" + canonical_reviewer_ref + "|" + canonical_scope_ref))
   ```

   (truncated or full lowercase hex / base64url token of 16–128 characters matching `^[A-Za-z0-9._:-]+$`).
2. **Cycle detection (`G1` single-Mediator and `G2` cross-Mediator):** Before forwarding, `M` checks whether `tok` is already present in `sub_delegation.cycle_trail`. If found, `M` **MUST** fail closed with `impact.cycle_detected`, keep the branch `unconfirmed` (never self-clearing or deadlocking into clearance), and strip `cycle_trail` before returning any response to the original requester.
3. **Hop budget:** Every forward hop MUST decrement `remaining_hops` by 1. Reaching `remaining_hops === 0` forbids further sub-delegation (`impact.hop_limit_exceeded`, branch stays `unconfirmed`).
4. **Duplicate suppression (`G3`):** Within the same `(root_request_id, canonical_reviewer_ref, canonical_scope_ref)`, a Mediator deduplicates repeated sub-requests by coalescing onto the single active in-flight evaluation (or cached valid receipt for the identical digest/scope) rather than fan-out multiplying work or double-counting coverage.
5. **Optional depth-hiding padding:** A Mediator MAY pad `cycle_trail` to a fixed cardinality with unlinkable random decoy tokens on inter-Mediator forwards (while keeping `remaining_hops` bounded) and **MUST** strip `cycle_trail` from requester-visible `query.answer` payloads, events, errors, logs, and exports.

### 7.2 Explicit Inference and Privacy Boundaries (No Blanket Zero-Leakage Claim)

This profile **explicitly avoids any blanket "zero-leakage" claim**. Cryptographic redaction hides payload fields and reviewer identities, but traffic metadata (timing, hop counters, and repeated queries) still conveys bounded side-channel information across trust boundaries. Implementers MUST evaluate their deployment against the following normative threat matrix:

| Party | What This Party **CANNOT** Infer (Protected by Profile) | What This Party **CAN** Still Infer (Residual Side Channels) | Recommended Mitigations |
| --- | --- | --- | --- |
| **Original Requester** | Private reviewer DIDs, sub-delegation graph topology, internal evidence refs, withheld dimensions (`cost`, `schedule`, `exception`, etc.), branch counts, or which private party closed a cycle (`cycle_trail` is never returned). | Total end-to-end wall-clock latency (which may loosely correlate with multi-hop delegation or human escalation), coarse status transitions (`incomplete` -> `complete`), and binary existence of *some* unconfirmed/impacted branch when status changes across repeated probes. | Enforce query rate limits and minimum scope granularity; optionally batch/jitter `OnQueryAnswered` notifications; suppress aggregate totals that enable subtraction across probes. |
| **Upstream Mediator (`M1`)** | Downstream internal sub-delegation topology inside a peer organisation's Mediator (`M2`), private reviewer identities behind `M2`, or raw evidence retained locally by reviewers. | Immediate first-hop peers `M1` directly routed to, whether `M2` returned `unconfirmed` / `cycle_detected`, response latency from `M2`, and whether a sub-request re-entered `M1` matching one of `M1`'s own `K_m` HMAC tokens (confirming a loop closed back onto `M1`'s own candidate target). | Isolate `K_m` per `root_request_id` and discard after request expiry so tokens cannot be correlated across distinct requests. |
| **Downstream Mediator (`M2`)** | Identities of upstream reviewers inside `M1` (HMAC tokens in `cycle_trail` are keyed by `M1`'s private `K_m` and unlinkable to `M2`), original requester's internal coverage count, or sibling branches outside `M2`. | Remaining hop budget (`remaining_hops`), current `cycle_trail.length` (an upper bound on prior hops unless decoy-padded), request arrival cadence/timing, and repeated `root_request_id` arrival frequency. | Optional fixed-length decoy padding in `cycle_trail` between Mediators; rotate `opaque_scope_ref` per request; enforce strict TTLs on `root_request_id` correlation state. |
| **Sub-Reviewer** | Original requester's broader coverage set, sibling reviewer identities/verdicts, upstream `K_m` keys, or other branches' findings. | Exact `subject`, `base_revision`, `proposed_revision_digest`, `opaque_scope_ref`, `requested_quantum`, `remaining_hops` (if exposed by its local Mediator), and timing/frequency of requests routed to it. | Only dispatch `subject` after Outbound Dispatch Check passes; local Mediator MAY omit `cycle_trail` when delivering the leaf assessment prompt to a non-delegating reviewer (`permitted: false`). |

---

## 8. Escalation and Execution Separation (Case D)

1. **Escalation (`§20.6`):** Decisions outside delegated `commitment_authority`, unresolved conflicts, missed deadlines, unsupported peers, cycles, or requests to expand Impact Quantum ceilings **MUST** suspend via `escalate.human` / `v2.3 §20.6` (`au.tailor.pact/mandate-escalation` with single-use `challenge_nonce` and retry binding), setting `escalation_required: true` and an opaque `escalation_ref`.
2. **Term mutation invalidates receipts:** If a human escalation decision modifies the proposed revision's terms, the revision digest changes (`proposed_revision_digest'`), which **MUST** invalidate all prior receipts bound to the superseded digest (Case C1 / Case D).
3. **Hard execution boundary (`§25.6`):** `impact-assessment-aggregate.json` hardcodes `"authorises_execution": false`. Even when `impact_status === "no_impact_confirmed"` and `coverage_status === "complete"` with `verification_level === "cryptographic"`, the aggregate **NEVER** satisfies `§25.6` / `§25.7` apply attestation (`authorization_proof`) and **NEVER** authorises a payment, contract variation, or policy publication.

---

## 9. Profile Error Codes (`Appendix A.1` Custom Namespace)

Errors returned under this profile follow `Appendix A.1` (`errors[]` with `code`, `description`, optional redacted `metadata`). Requester-visible `metadata` **MUST NOT** contain private reviewer DIDs, internal branch counts, `cycle_trail` tokens, or withheld finding values.

| Code | HTTP Status | Meaning |
| --- | --- | --- |
| `impact.profile_unsupported` | 422 | Required peer does not advertise `capabilities.delegatedImpactAssessment: true` (Case E1). |
| `impact.dispatch_unauthorized` | 403 | Outbound Dispatch Check failed for the requested target/scope. |
| `impact.return_unauthorized` | 403 | Inbound Return Check failed; finding cannot cross back under policy. |
| `impact.signature_unverified` | 422 | Receipt signature missing, skipped (`structural`), tampered, or algorithm disallowed (Case F). |
| `impact.key_unenrolled` | 422 | `signing_key_id` is not enrolled for `reviewer_authority.principal_did` (Case F3). |
| `impact.key_revoked` | 422 | `signing_key_id` or governing Mandate is revoked or expired (Case C2 / F3). |
| `impact.digest_mismatch` | 409 | Receipt `proposed_revision_digest` does not match active request revision (Case C1). |
| `impact.receipt_replayed` | 409 | Receipt replayed across branches or requests (Case C4). |
| `impact.invalid_expiry` | 422 | Missing, unparseable, or non-forward (`expires_at <= anchor`) RFC 3339 timestamp; fails closed. |
| `impact.expiry_horizon_exceeded` | 422 | Validity horizon exceeds the `366`-day (`31,622,400 s`) fail-closed maximum, or receipt `expires_at` outlives governing request `expires_at` (Case C5 / C6). |
| `impact.cycle_detected` | 409 | Single- or cross-Mediator referral cycle detected fail-closed (Case G1 / G2). |
| `impact.hop_limit_exceeded` | 422 | `sub_delegation.remaining_hops` exhausted before coverage resolved. |
| `impact.execution_guard_blocked` | 403 | Caller attempted `§25.6` execution/apply using only an impact aggregate without `authorization_proof` (Case D). |

---

## 10. Reference Verifier, Reproducible Fixtures, and Test Suite (Cases A–H)

A zero-dependency Node ESM reference verifier, deterministic **TEST-ONLY** Ed25519 keypairs, reproducible RFC 8785 (JCS) signed fixtures, and automated test suite covering Cases A–H (including Authorised Exception / Rev 2 retained) live in [`./delegated-impact-assessment/`](./delegated-impact-assessment/README.md).

| Case | Scenario | Key Normative Assertions |
| --- | --- | --- |
| **Case A** | Private clearance (2 required reviewers return verified `no_impact_confirmed`) | `no_impact_confirmed` + `complete` + `cryptographic` + `authorises_execution: false`; zero leak across answers, `§13.7` events, errors, logs, and exports. |
| **Case B** | Mixed findings + independent dimension ceilings | `impact_identified` + `incomplete`; permitted cost band returned; withheld schedule/evidence/branch count/pending reviewer stripped across all 5 surfaces. |
| **Case C** | Stale, expired, changed coverage, replayed, and >366-day horizon violations (C1–C6) | Digest drift, expired/revoked authority, coverage set change, receipt replay, and >366-day request/receipt expiry horizons all fail closed (`stale` / `unconfirmed`), never `no_impact_confirmed`. |
| **Case D** | Escalation & `§25.6` execution guard | Exceeding `commitment_authority` suspends via `§20.6` (`challenge_nonce`); clear aggregate fails closed at `§25.6`; term edits invalidate prior receipts. |
| **Case E** | Unsupported peer, ordinary response, timeout / `§10.7` (E1–E3) | Missing capability, ordinary `query.respond`/`proposal.review-noted`, and timeout past `abstention_ttl` stay `unconfirmed` / `incomplete` with manual escalation. |
| **Case F** | Structurally valid / unverified / tampered / unenrolled / revoked (F1–F3) | Schema rejects `structural` + (`complete` or `no_impact_confirmed`); tampered payload fails Ed25519 JCS check; unenrolled/revoked key fails closed. |
| **Case G** | Single- & cross-Mediator cycles + duplicate suppression (G1–G3) | `A->B->A` and `M1:A->M2:B->M1:A` fail closed (`impact.cycle_detected`); duplicate sub-request coalesced; zero private identities or `cycle_trail` leaked to requester. |
| **Case H** | Authorised Exception / Retained Revision (H1–H2) | Rev 3 assessed while retaining `applicable_revision: "rev-2"` with `changes_applicable_revision: false`; `revision_and_review_date` discloses date, `withheld` leaks zero exception fields across all 5 surfaces. |

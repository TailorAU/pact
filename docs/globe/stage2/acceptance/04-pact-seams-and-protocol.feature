Feature: PACT v2.3 Protocol Alignment and Strict Fabric-to-Fabric Seam Verification
  PACT Globe exposes read-only public truth and citation APIs for external Loom engines and verifies
  strict cross-Loom Fabric-to-Fabric Seam manifests without ever storing private Loom data.

  @REQ-PG-PACT-001
  Scenario: Resolve paginated public truth queries and canonical citations via IPactClient HTTP contract
    Given an external Loom engine requests GET /api/v1/pact/truth?jurisdiction=INTL&limit=20 and GET /api/v1/pact/citations/:id for a public standard
    When PACT Globe resolves both versioned endpoints
    Then /api/v1/pact/truth returns HTTP 200 with at most 20 items and a deterministic nextCursor
    And /api/v1/pact/citations/:id returns HTTP 200 with canonical metadata, authority headquarters, effective timestamp T, prev_hash, and RFC 8785 SHA-256 content digest
    And unknown citation IDs return HTTP 404

  @REQ-PG-PACT-002
  Scenario: Verify cross-Loom Fabric-to-Fabric Seam manifests and fail closed on whole-Loom, same-Loom, or invalid proofs
    Given three Seam manifests: (A) distinct local_loom_ref and remote_loom_ref linking Fabric A to Fabric B with valid mutual PACT v2.3 proofs, (B) Fabric A to wildcard "*" or same-Loom Fabric C, and (C) distinct Looms with an expired or missing authorization_proof
    When POST /api/v1/pact/seams/verify evaluates each manifest
    Then manifest A returns HTTP 200 with verified=true
    And manifest B fails closed with HTTP 400 citing the strict cross-Loom Fabric-to-Fabric invariant
    And manifest C fails closed with HTTP 403 and a PACT Section A.1 error envelope

  @REQ-PG-PACT-003
  Scenario: Validate embedded PACT v2.3 envelopes and Globe schemas while rejecting private Loom data
    Given an incoming request payload containing private Fabric body fields or an authorization_proof failing spec/v2.3/schemas/authorization-proof.json
    When PACT Globe validates the request against spec/v2.3/schemas/ and globe/schemas/ at the API boundary
    Then the server rejects the request with HTTP 400
    And zero private Fabric documents, .HMAN records, or tenant credentials are stored or logged

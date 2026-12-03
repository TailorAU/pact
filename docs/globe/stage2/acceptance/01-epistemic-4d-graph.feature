Feature: 4D Epistemic Coordinate Graph (X, Y, Z, T)
  PACT Globe projects public truth, legislation, standards, and verified claims onto 4D coordinates
  with honest provenance, verified authority headquarters, and off-map universal axioms.

  @REQ-PG-GRAPH-001
  Scenario: Compute topological Z depth and preserve pre-1900 historical dates without cycle hangs
    Given a public truth dataset with root claims, dependent claims, a 2-node dependency cycle, and a statute dated 1898-05-01
    When the 4D coordinate graph builder projects the dataset
    Then root claims receive Z equal to 0
    And dependent claims receive Z equal to max parent Z plus 1
    And cyclic nodes terminate with finite Z greater than or equal to 0
    And the 1898 statute retains effective timestamp T in 1898

  @REQ-PG-GRAPH-002
  Scenario: Route standards with real issuing bodies to verified headquarters and reject substring traps
    Given public records citing BIPM SI Brochure, ISO-27001, WHO International Health Regulations, and trap strings "slogan", "majorca", and "Lake Victoria"
    When geographic anchor resolution executes for each record
    Then BIPM resolves to Sevres headquarters coordinates
    And ISO and WHO resolve to Geneva headquarters coordinates
    And none of the substring traps match an unrelated jurisdiction

  @REQ-PG-GRAPH-003
  Scenario: Keep placeless universal axioms and multilateral compacts off ground map pins by default
    Given a dataset containing the speed of light constant and a trilateral cooperation compact alongside jurisdiction-bound statutes
    When the default PACT Globe ground view renders
    Then zero placeless universal axioms appear as ground pins
    And zero multilateral compacts without a single issuing HQ appear as ground pins
    And all placeless entries appear in the Universal Axioms drawer on desktop and mobile

  @REQ-PG-GRAPH-004
  Scenario: Map au.tailor.pact/epistemics protocol states to honest UI badges and live filtered counts
    Given a graph containing static reference items and au.tailor.pact/epistemics nodes across consensus states (proposed, open, contested, aligned, verified) and tiers (empirical, institutional, interpretive, conjecture)
    When the user applies a jurisdiction or time cutoff filter and inspects the 4D dock legend
    Then static reference items carry reference badges and never carry a verified consensus badge
    And UI badges and shader legend swatches deterministically match the epistemics protocol consensus state and tier
    And displayed node and edge counts equal the active filtered subgraph

  @REQ-PG-GRAPH-005
  Scenario: Scrub effective time T into the past and restore Live (All T) visibility
    Given the user scrubs the T timeline slider to a historical date that hides newly polled claims
    When the user clicks the Live control or drags the slider to its rightmost sentinel
    Then the time cutoff resets to positive infinity
    And newly polled claims immediately become visible again

  @REQ-PG-GRAPH-006
  Scenario: Keep dense jurisdiction pillars readable and selectable at overview zoom
    Given a single jurisdiction containing 60 co-located statutes rendered at zoom 4.5
    When the 4D overview layer computes screen-space orb placement
    Then selectable orbs or summary clusters maintain at least 6 px center-to-center spacing
    And zooming in or selecting a cluster expands individual statute nodes

  @REQ-PG-GRAPH-007
  Scenario: Use neutral 0D-to-4D PACT Globe terminology across UI and public APIs
    Given the /globe and /globe/embed routes and public metadata API render
    When visible headings, drawers, and API fields are inspected
    Then the primary 4D surface identifies as PACT Globe
    And all stack terms match the 0D Strand through 4D PACT Globe plus Fabric-to-Fabric Seam hierarchy

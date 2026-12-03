Feature: Pluggable Public Telemetry Adapters and Bounded Ingestion
  All public telemetry feeds run behind a typed adapter port with bounded streaming IO,
  stale-grace caching, binary WebSocket safety, and accurate market/spatial parsing.

  @REQ-PG-FEEDS-001
  Scenario: Preserve expired singleton entries through stale-grace window on upstream outage
    Given a cached singleton feed entry whose TTL has expired
    When a subsequent request triggers a loader that rejects with HTTP 503
    Then getStaleCached returns the prior valid payload marked degraded
    And the upstream error is never cached as live data

  @REQ-PG-FEEDS-002
  Scenario: Abort oversized upstream streams and reject PKZIP bombs without OOM
    Given a chunked HTTP response exceeding 16 MiB and a zip archive inflating past 32 MiB
    When the bounded stream reader and PKZIP extractor process the payloads
    Then the HTTP stream cancels immediately upon exceeding 16 MiB
    And PKZIP decompression rejects the archive via maxOutputLength and EOCD/encryption checks

  @REQ-PG-FEEDS-003
  Scenario: Return uniform live, degraded, or reference metadata from PublicTelemetryAdapter
    Given a PublicTelemetryAdapter whose upstream provider is unavailable
    When the route invokes the adapter with an AbortSignal
    Then the response reports mode as degraded or reference with a non-empty source string
    And zero synthetic values are misrepresented as live telemetry

  @REQ-PG-FEEDS-004
  Scenario: Race aviation ADS-B upstreams within 2000 ms p95 without loser trail corruption
    Given two ADS-B endpoints where upstream A returns malformed JSON HTTP 200 and upstream B returns valid aircraft within 1.2 s
    When GET /api/globe/flights executes
    Then upstream A is rejected and aborted
    And upstream B wins within 2000 ms
    And trailStore mutates strictly once per aircraft from the winning payload

  @REQ-PG-FEEDS-005
  Scenario: Decode binary maritime WebSocket frames synchronously before socket close settles
    Given an AIS WebSocket emitting a binary ArrayBuffer vessel frame followed immediately by a binary error frame and close
    When the maritime adapter collects the WebSocket window
    Then both binary frames decode synchronously before close settlement completes
    And the server error is surfaced rather than cached as an empty live list

  @REQ-PG-FEEDS-006
  Scenario: Parse energy market dispatch intervals using exact NER Clause 3.9.3 intervention rules
    Given a DispatchIS CSV containing INTERVENTION=0 and INTERVENTION=1 rows for 5 regions and interconnector V-S-MNSP1
    When the national energy jurisdiction pack parses the archive
    Then exactly 5 unique regions are emitted
    And settlement prices use INTERVENTION=0 while regional demand and interconnector MW flows use INTERVENTION=1
    And interconnector V-S-MNSP1 reports live MW flow without duplicated fallback labels

  @REQ-PG-FEEDS-007
  Scenario: Run public spatial SQL queries concurrently with bounded timeouts and startsWith station matching
    Given four public spatial SQL queries failing post-boot plus a transit station table containing both "Kingston Rd" and "Kingston Station"
    When GET /api/globe/spatial executes
    Then queries run concurrently via Promise.allSettled with <= 4500 ms per-query timeouts
    And total DB failure reports dbConnected=false and mode=reference within 5000 ms
    And key station resolution prefers startsWith matches before substring matches

  @REQ-PG-FEEDS-008
  Scenario: Decode XML entities in a single pass and guard satellite orbit stepMinutes <= 0
    Given a GDACS XML string containing "&amp;lt;script&amp;gt;" and an orbit propagation call with stepMinutes=0
    When the XML entity decoder and satellite orbit propagator execute
    Then single-pass XML decoding outputs "&lt;script&gt;" with zero double-unescaping
    And orbit propagation returns immediately without an infinite loop

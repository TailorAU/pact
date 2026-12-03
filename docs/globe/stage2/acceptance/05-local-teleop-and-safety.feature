Feature: Local Robotics Teleop Cockpit, PACT v2.3 Section 25 Gate, and Privacy Boundary
  Optional browser-to-loopback teleop runs strictly on top-level /globe with fail-closed hardware
  authorization proofs, explicit E-Stop release edges, 300 ms dead-man cutoffs, and local-frame GPS isolation.

  @REQ-PG-TELEOP-001
  Scenario: Pilot a pluggable EmbodimentProfile in public sandbox mode on top-level /globe only
    Given the Teleop Cockpit loads the reference unitree-h1 EmbodimentProfile on top-level /globe
    When the operator commands forward and yaw motion and releases input
    Then pose integrates within profile velocity and geofence bounds and settles to stationary with zero idle drift
    And /globe/embed mounts zero Teleop Cockpit components

  @REQ-PG-TELEOP-002
  Scenario: Enforce PACT v2.3 Section 25.7 fail-closed hardware authorization gate on client and bridge
    Given a hardware-mode bridge connection with speed cap sliders and a structural mandate plus PACT v2.3 Section 17.6 authorization_proof
    When the authorization_proof is missing or expired, the mandate is unattested or robot_id-mismatched, a slider is edited after attesting, or target mode switch is attempted while connected
    Then unattested wire frames omit mandate_id and mandate_attested
    And slider edits immediately revoke human attestation
    And target-mode buttons remain disabled while connecting or connected
    And the hardware bridge rejects every non-compliant command fail-closed without accepting a Section 19 Mandate alone as a substitute for Section 17.6 authorization_proof

  @REQ-PG-TELEOP-003
  Scenario: Enforce Spacebar E-Stop priority and bounded monotonic-timestamp stale-bounce guard
    Given a range slider holds focus when Spacebar is pressed and an operator later releases E-Stop at releaseTs=10000
    When Spacebar triggers and bridge telemetry arrives with cmd_ts=9950 (at t=10100 and t=10450), cmd_ts=10000 (at t=10020), or cmd_ts absent
    Then Spacebar latches E-Stop even while the range slider holds focus
    And isStalePreReleaseEstop suppresses cmd_ts=9950 only while now minus releaseTs is less than 450 ms
    And rejected releases snap back to E-Stop at 450 ms
    And both post-release cmd_ts=10000 and absent cmd_ts fail closed and latch E-Stop immediately

  @REQ-PG-TELEOP-004
  Scenario: Enforce <= 300 ms dead-man actuator zero callback on the local bridge
    Given an active local bridge pilot commanding non-zero velocity at t=10.00s
    When no further valid heartbeat arrives by t=10.35s
    Then the dead-man watchdog detects timeout within 300 ms
    And effective_cmd returns (0, 0, 0, stand, estop)
    And on_command(0, 0, 0, stand, estop) is invoked immediately without waiting for another packet

  @REQ-PG-TELEOP-005
  Scenario: Prevent Private Local-Frame GPS and local camera URLs from leaking to public surfaces
    Given Private Local-Frame Mode is enabled (default) and the local bridge reports private coordinates (-27.12345, 153.54321)
    When telemetry frames arrive, the user disconnects, an unexpected WS drop occurs, or the cockpit closes
    Then robotState coordinates remain clamped to the public sandbox origin
    And URL #gv hash, Chase Cam, tile requests, and public API calls never carry private coordinates
    And non-loopback camera URLs are rejected

  @REQ-PG-TELEOP-006
  Scenario: Require explicit estop_release=true edge on the bridge to unlatch E-Stop
    Given a bridge latched in E-Stop by a secondary observer estop_edge while the active pilot emits 20 Hz estop=false heartbeats
    When routine heartbeats arrive without estop_release=true and later an explicit estop_release=true frame arrives
    Then every routine heartbeat is rejected with velocity zeroed and E-Stop remaining latched
    And only the explicit estop_release=true frame clears the E-Stop latch

  @REQ-PG-TELEOP-007
  Scenario: Hold pre-telemetry driving commands and preserve wsRef until onclose on top-toggle cockpit close
    Given a newly opened teleop WebSocket before first teleop.state and later an active session closed via the top-bar cockpit toggle
    When driving intervals tick before teleop.state and ws.close() fires with queued post-close messages followed by ws.onclose
    Then driving heartbeats and E-Stop release wait until first teleop.state confirms mode and robot_id
    And closing via the top toggle keeps wsRef intact while intentionalCloseRef suppresses post-close callbacks
    And ws.onclose transitions bridgeStatus to disconnected so target-mode buttons and Connect are re-enabled

  @REQ-PG-TELEOP-008
  Scenario: Enforce CSWSH Origin/token lock, single pilot lease, payload validation, geofence, and Euclidean speed cap
    Given a local bridge configured with max_vx=0.3 and geofence_radius_m=50
    When an unapproved Origin connects, a NaN velocity payload arrives, a secondary observer sends a drive command, and a diagonal command (vx=0.3, vy=0.3) is sent near the boundary
    Then the unapproved Origin closes with WS code 1008
    And NaN or boolean-as-float payloads fail closed without extending the watchdog timer
    And secondary observer drive commands are rejected while estop_edge remains permitted
    And Euclidean speed hypot(vx, vy) stays <= 0.3 with max_vy <= 0.135
    And outward geofence commands clamp to zero while inward recovery remains permitted

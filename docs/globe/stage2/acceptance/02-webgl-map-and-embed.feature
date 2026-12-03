Feature: 2D/3D MapLibre Canvas, WebGL2 Layer, Dedicated Worker CSP, and Sandboxed Embed
  PACT Globe renders vector/raster basemaps and custom WebGL2 4D layers across projection transitions,
  recovers from WebGL context loss, and provides a strictly read-only iframe embed route.

  @REQ-PG-MAP-001
  Scenario: Normalize Z elevation continuously across the zoom 11 to 12 Globe-to-Mercator blend band
    Given a 3D Globe scene with Z=2 consensus orbs
    When the camera zooms from 10.5 through 11.5 to 12.5
    Then GPU shader and CPU picker screen altitudes change by at most 2x per zoom step
    And zero NaN or off-screen coordinate explosions occur

  @REQ-PG-MAP-002
  Scenario: Keep custom WebGL2 4D layer ordered above opaque basemaps and restore VAO state
    Given a 3D Globe displaying custom 4D orbs over the dark vector basemap
    When the user switches basemap from dark to satellite and then to light
    Then the custom WebGL2 layer sits at the top of the style layer stack above opaque basemap tiles
    And VAO bindings are restored to the pre-draw binding after each frame

  @REQ-PG-MAP-003
  Scenario: Recover from WebGL context loss without orphaned layers or leaked intervals
    Given an active 3D Globe canvas with a running blocking-node pulse timer
    When the canvas emits webglcontextlost followed by webglcontextrestored
    Then the prior custom layer and pulse timer are torn down
    And style reload creates exactly one active WebGL2 custom layer instance with zero console errors

  @REQ-PG-MAP-004
  Scenario: Serve least-privilege tile CSP on /maplibre-gl-worker.js so basemap tiles render
    Given a browser loads /globe and spawns the dedicated worker at /maplibre-gl-worker.js
    When HTTP headers on /maplibre-gl-worker.js and rendered tiles are inspected
    Then the worker CSP allows connect-src and img-src for configured tile hosts
    And the worker CSP excludes ws://127.0.0.1 and blanket wss:
    And vector coastlines and raster tiles render visibly on dark, satellite, and light basemaps

  @REQ-PG-MAP-005
  Scenario: Render read-only sandboxed /globe/embed viewport with strict postMessage origin guards
    Given an external Loom Fabric Workspace embeds /globe/embed from an allow-listed origin and an untrusted iframe attempts a spoofed postMessage
    When /globe/embed boots and receives schema-validated flyTo, selectEntity, setLayers, and untrusted messages
    Then /globe/embed emits an outbound ready message strictly to the verified parent targetOrigin and never to wildcard "*"
    And /globe/embed executes allow-listed messages strictly when event.source equals window.parent and event.origin is allow-listed
    And /globe/embed performs zero cookie, localStorage, or sessionStorage access, mounts zero teleop WebSocket UI, and omits localhost connect-src
    And requests from non-allow-listed parent origins are blocked by PACT_EMBED_FRAME_ANCESTORS

  @REQ-PG-MAP-006
  Scenario: Maintain zero idle WebGL repaints and zero React hooks lint errors across vertical slices
    Given /globe sits stationary for 5 seconds with no user input and no active pulse nodes
    When WebGL draw invocations and ESLint checks are measured
    Then idle WebGL draw calls equal 0 per second
    And in-flight fetches cancel via AbortController on unmount
    And ESLint reports 0 errors and 0 warnings across all globe vertical slices

  @REQ-PG-MAP-007
  Scenario: Render shortest-path antimeridian Bezier arcs and ndcZ depth-ordered CPU orb picking
    Given a 3D Globe displaying a Bezier arc from longitude +151 to -122 and two orbs overlapping at the same screen pixel with distinct ndcZ depths
    When arc geometry is generated and CPU picking evaluates the screen pixel
    Then the Bezier arc traverses the shortest longitude delta (<= 180 degrees) across the antimeridian
    And out-of-frustum points (ndcZ < -1 or ndcZ > 1) are rejected
    And CPU picking selects the foreground orb with the minimum ndcZ depth

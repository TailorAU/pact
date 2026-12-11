import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { computeGalacticPlaneBasis, vec3Dot, vec3Length } from "../../src/client/digital-twin-math.js";
import { getOrrerySatelliteOffsetRadius, resolveVisualParentId } from "../../src/client/solar-state.js";
import {
  classifySatelliteVisualTier,
  equatorialRaDecToEclipticUnit,
  extractDeepSkyTargetsFromSolarEnvelope,
  FALLBACK_ROMAN_FIRST_LIGHT_TARGETS,
  formatDeclination,
  formatGroundLatLon,
  formatRightAscension,
  getSatelliteVisualStyle,
  parseSatellitesEnvelope,
  parseWeatherRadarEnvelope,
  RADAR_MAX_ZOOM,
  RADAR_RASTER_LAYER_ID,
  SATELLITES_LIVE_REFRESH_MS,
} from "../../src/client/space-overlays.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

test("parseSatellitesEnvelope parses live SGP4 contracts, tracks per-point altKm, and rejects invalid coordinates", () => {
  assert.equal(SATELLITES_LIVE_REFRESH_MS, 10_000);

  const parsed = parseSatellitesEnvelope({
    mode: "live",
    source: "celestrak-gp",
    fetchedAt: "2026-12-11T04:10:00.000Z",
    staleReason: null,
    items: [
      {
        id: "norad-25544",
        name: "ISS (ZARYA)",
        noradId: 25544,
        category: "station",
        orbitRegime: "LEO",
        lat: -27.47,
        lon: 153.03,
        altitudeKm: 421.4,
        altKm: 421.4,
        velocityKms: 7.66,
        inclinationDeg: 51.64,
        periodMin: 92.9,
        epoch: "2026-12-11T03:00:00Z",
        orbitTrack: [
          { lat: -27.47, lon: 153.03, altKm: 421.4 },
          { lat: -24.1, lon: 156.8, altKm: 421.8 },
        ],
      },
      {
        id: "norad-41836",
        name: "HIMAWARI-9",
        noradId: 41836,
        category: "geo",
        orbitRegime: "GEO",
        lat: 0.02,
        lon: 140.7,
        altitudeKm: 35786.2,
        velocityKms: 3.07,
        inclinationDeg: 0.05,
        periodMin: 1436.1,
        track: [{ lat: 0.02, lon: 140.7 }],
      },
      {
        id: "invalid-lat",
        name: "BAD SAT",
        lat: 999,
        lon: 10,
        altitudeKm: 500,
      },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.mode, "live");
  assert.equal(parsed.source, "celestrak-gp");
  assert.equal(parsed.items.length, 2);

  const iss = parsed.items[0]!;
  assert.equal(iss.id, "norad-25544");
  assert.equal(iss.noradId, 25544);
  assert.equal(iss.orbitRegime, "LEO");
  assert.equal(iss.altitudeKm, 421.4);
  assert.equal(iss.velocityKms, 7.66);
  assert.equal(iss.inclinationDeg, 51.64);
  assert.equal(iss.periodMinutes, 92.9);
  assert.equal(iss.track.length, 2);
  assert.equal(iss.track[1]!.altKm, 421.8);

  const himawari = parsed.items[1]!;
  assert.equal(himawari.orbitRegime, "GEO");
  assert.equal(himawari.altitudeKm, 35786.2);

  // Visual tier classification and priority ordering
  assert.equal(classifySatelliteVisualTier("ISS (ZARYA)", "station"), "station");
  assert.equal(classifySatelliteVisualTier("HST", "science"), "telescope");
  assert.equal(classifySatelliteVisualTier("NOAA-20", "weather"), "weather");
  assert.equal(classifySatelliteVisualTier("HIMAWARI-9", "geo"), "weather");
  assert.equal(classifySatelliteVisualTier("STARLINK-31245", "satellite"), "leo");

  const issStyle = getSatelliteVisualStyle(iss);
  const hstStyle = getSatelliteVisualStyle({ name: "HST", category: "science" });
  const himStyle = getSatelliteVisualStyle(himawari);
  assert.ok(issStyle.priority < hstStyle.priority);
  assert.ok(hstStyle.priority < himStyle.priority);
});

test("parseWeatherRadarEnvelope prefers same-origin proxy tileUrlTemplate, selects latest observed frame, and rejects spoofed URLs", () => {
  assert.equal(RADAR_RASTER_LAYER_ID, "pact-live-weather-radar");
  assert.equal(RADAR_MAX_ZOOM, 7);

  const proxyParsed = parseWeatherRadarEnvelope({
    mode: "live",
    source: "rainviewer-public-radar",
    items: [
      {
        id: "rainviewer:observed:100",
        kind: "observed",
        timestamp: "2026-12-11T03:50:00.000Z",
        host: "https://tilecache.rainviewer.com",
        tilePath: "/v2/radar/older",
        tileUrlTemplate: "/api/globe/weather/tile/{z}/{x}/{y}.png?path=%2Fv2%2Fradar%2Folder",
      },
      {
        id: "rainviewer:observed:200",
        kind: "observed",
        timestamp: "2026-12-11T04:00:00.000Z",
        host: "https://tilecache.rainviewer.com",
        tilePath: "/v2/radar/latest",
        tileUrlTemplate: "/api/globe/weather/tile/{z}/{x}/{y}.png?path=%2Fv2%2Fradar%2Flatest",
      },
      {
        id: "rainviewer:nowcast:300",
        kind: "nowcast",
        timestamp: "2026-12-11T04:10:00.000Z",
        host: "https://tilecache.rainviewer.com",
        tilePath: "/v2/radar/forecast",
        tileUrlTemplate: "/api/globe/weather/tile/{z}/{x}/{y}.png?path=%2Fv2%2Fradar%2Fforecast",
      },
    ],
  });

  assert.ok(proxyParsed);
  assert.equal(proxyParsed.kind, "observed");
  assert.equal(proxyParsed.id, "rainviewer:observed:200");
  assert.equal(
    proxyParsed.urlTemplate,
    "/api/globe/weather/tile/{z}/{x}/{y}.png?path=%2Fv2%2Fradar%2Flatest",
  );
  assert.equal(proxyParsed.frameCount, 3);

  // Backwards-compatible fallback when server lacks tileUrlTemplate (strict host allow-list enforced)
  const fallbackParsed = parseWeatherRadarEnvelope({
    mode: "live",
    source: "rainviewer-public-radar",
    items: [
      {
        id: "rainviewer:observed:200",
        kind: "observed",
        timestamp: "2026-12-11T04:00:00.000Z",
        host: "https://tilecache.rainviewer.com",
        tilePath: "/v2/radar/abc123",
      },
    ],
  });
  assert.ok(fallbackParsed);
  assert.equal(
    fallbackParsed.urlTemplate,
    "https://tilecache.rainviewer.com/v2/radar/abc123/256/{z}/{x}/{y}/2/1_1.png",
  );

  // Fail-closed rejection of evil hosts, path traversal, and scheme-smuggled templates
  const rejected = parseWeatherRadarEnvelope({
    mode: "live",
    items: [
      {
        id: "evil-1",
        kind: "observed",
        timestamp: "2026-12-11T04:00:00.000Z",
        host: "https://tilecache.rainviewer.com.evil.example",
        tilePath: "/v2/radar/abc",
        tileUrlTemplate: "https://evil.example/{z}/{x}/{y}.png",
      },
      {
        id: "evil-2",
        kind: "observed",
        timestamp: "2026-12-11T04:00:00.000Z",
        host: "https://tilecache.rainviewer.com",
        tilePath: "/v2/../../etc/passwd",
        tileUrlTemplate: "/api/globe/weather/tile/../{z}/{x}/{y}.png",
      },
    ],
  });
  assert.equal(rejected, null);
});

test("Roman Dec 7, 2026 First-Light Deep-Sky Targets: exact J2000 equatorial->ecliptic astronomy, Sgr A* Galactic alignment, and safe NASA links", () => {
  // 1. Vernal Equinox (RA=0, Dec=0) -> +X
  const vernal = equatorialRaDecToEclipticUnit(0, 0);
  assert.ok(Math.abs(vernal.x - 1) < 1e-9);
  assert.ok(Math.abs(vernal.y) < 1e-9);
  assert.ok(Math.abs(vernal.z) < 1e-9);

  // 2. North Celestial Pole (RA=0, Dec=+90) -> tilted 23.43928 deg toward +Y
  const ncp = equatorialRaDecToEclipticUnit(0, 90);
  const epsRad = (23.43928 * Math.PI) / 180;
  assert.ok(Math.abs(ncp.x) < 1e-9);
  assert.ok(Math.abs(ncp.y - Math.sin(epsRad)) < 1e-6);
  assert.ok(Math.abs(ncp.z - Math.cos(epsRad)) < 1e-6);

  // 3. All 4 historic Dec 7, 2026 Roman First-Light targets have exact IDs and unit vectors
  assert.deepEqual(
    FALLBACK_ROMAN_FIRST_LIGHT_TARGETS.map((t) => t.id),
    ["carina-nebula", "galactic-center", "lmc-core", "abell-3128"],
  );
  for (const t of FALLBACK_ROMAN_FIRST_LIGHT_TARGETS) {
    assert.ok(Math.abs(vec3Length(t.unitDirEcliptic) - 1) < 1e-9);
    assert.equal(t.releaseDate, "2026-12-07");
    const galleryUrl = new URL(t.nasaGalleryUrl);
    assert.equal(galleryUrl.protocol, "https:");
    assert.ok(galleryUrl.hostname === "nasa.gov" || galleryUrl.hostname.endsWith(".nasa.gov"));
  }

  // 4. Sgr A* aligns right onto the rendered 3D Milky Way Galactic Center basis!
  const sgrA = FALLBACK_ROMAN_FIRST_LIGHT_TARGETS.find((t) => t.id === "galactic-center")!;
  const gal = computeGalacticPlaneBasis();
  const angDeg = Math.acos(Math.max(-1, Math.min(1, vec3Dot(sgrA.unitDirEcliptic, gal.east0)))) * (180 / Math.PI);
  assert.ok(angDeg < 1.0, `Expected Sgr A* within 1.0 deg of Galactic Center basis, got ${angDeg.toFixed(3)} deg`);

  // 5. extractDeepSkyTargetsFromSolarEnvelope hydrates server deepSkyTargets and strips unsafe javascript: links
  const hydrated = extractDeepSkyTargetsFromSolarEnvelope({
    mode: "live",
    deepSkyTargets: [
      {
        id: "carina-nebula",
        name: "Carina Nebula",
        raDeg: 161.265,
        decDeg: -59.867,
        unitDirEcliptic: sgrA.unitDirEcliptic,
        constellation: "Carina",
        distanceLabel: "~8,500 ly",
        releaseDate: "2026-12-07",
        summary: "1-billion-pixel infrared mosaic",
        nasaGalleryUrl: "javascript:alert(1)",
      },
    ],
  });
  assert.equal(hydrated.length, 1);
  assert.equal(hydrated[0]!.id, "carina-nebula");
  assert.equal(hydrated[0]!.nasaGalleryUrl, "");

  // 6. Formatters & Roman L2 parent mapping
  assert.equal(formatRightAscension(161.265), "10h 45m (161.26°)");
  assert.equal(formatDeclination(-59.867), "−59° 52' (-59.87°)");
  assert.equal(formatGroundLatLon(-27.47, 153.03), "27.47° S, 153.03° E");
  assert.equal(resolveVisualParentId({ id: "roman", parentId: null }), "earth");
  assert.ok(getOrrerySatelliteOffsetRadius("roman", 0.01) > getOrrerySatelliteOffsetRadius("jwst", 0.01));
});

test("Client UI wiring preserves Radar OFF by default, Deep Sky toggle, 10s SGP4 refresh, and safe NASA links", () => {
  const appSrc = fs.readFileSync(path.join(GLOBE_PACKAGE_ROOT, "src", "client", "globe-app.ts"), "utf8");
  assert.match(appSrc, /pg-radar-btn/);
  assert.match(appSrc, /pg-deepsky-btn/);
  assert.match(appSrc, /let radarEnabled = false;/);
  assert.match(appSrc, /SATELLITES_LIVE_REFRESH_MS/);
  assert.match(appSrc, /RADAR_RASTER_LAYER_ID/);
  assert.match(appSrc, /validateExternalEntityUrl\(target\.nasaGalleryUrl\)/);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  formatQldBboxQuery,
  formatQldFreshnessBadge,
  formatSignedMw,
  mapAqiToColorHex,
  parseQldAirQualityEnvelope,
  parseQldEmergenciesEnvelope,
  parseQldPlanningEnvelope,
  parseQldSummaryEnvelope,
  parseQldTransitEnvelope,
  QLD_PLANNING_PDA_OVERLAY_ID,
  QLD_PLANNING_SDA_OVERLAY_ID,
  QLD_REGION_PRESETS,
  QLD_TRANSIT_REFRESH_MS,
  resolveQldPublicFeeds,
} from "../../src/client/qld-state.js";
import { resolvePublicFeedsFlags } from "../../src/client/tile-quadtree.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

test("QLD Regional Presets cover All QLD, SEQ / Brisbane, Gladstone, and Townsville / NQ with valid coordinates", () => {
  const ids = QLD_REGION_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, ["all-qld", "seq-brisbane", "gladstone", "townsville-nq"]);
  for (const p of QLD_REGION_PRESETS) {
    assert.ok(p.lat < -15 && p.lat > -30, `Expected Queensland latitude for ${p.id}, got ${p.lat}`);
    assert.ok(p.lon > 140 && p.lon < 156, `Expected Queensland longitude for ${p.id}, got ${p.lon}`);
    assert.ok(p.altitudeKm >= 50 && p.altitudeKm <= 3000);
  }
  assert.equal(QLD_TRANSIT_REFRESH_MS, 20_000);
});

test("SDK publicFeeds.qld resolves boolean true/false and fine-grained layer configs + strict bbox validation", () => {
  const allOn = resolveQldPublicFeeds(true);
  assert.deepEqual(allOn, {
    enabled: true,
    transit: true,
    airQuality: true,
    emergencies: true,
    planning: true,
    energyQld1: true,
    bboxQuery: null,
  });

  const allOff = resolveQldPublicFeeds(false);
  assert.equal(allOff.enabled, false);
  assert.equal(allOff.transit, false);

  const fineGrained = resolveQldPublicFeeds({
    transit: true,
    planning: true,
    bbox: [152.5, -28.0, 153.6, -26.8],
  });
  assert.equal(fineGrained.enabled, true);
  assert.equal(fineGrained.transit, true);
  assert.equal(fineGrained.planning, true);
  assert.equal(fineGrained.airQuality, false);
  assert.equal(fineGrained.emergencies, false);
  assert.equal(fineGrained.energyQld1, false);
  assert.equal(fineGrained.bboxQuery, "152.5000,-28.0000,153.6000,-26.8000");

  // Reject inverted or out-of-range bbox
  assert.equal(formatQldBboxQuery([154, -27, 152, -26]), null);
  assert.equal(formatQldBboxQuery([152, -26, 154, -28]), null);
  assert.equal(formatQldBboxQuery([190, -28, 195, -26]), null);

  // resolvePublicFeedsFlags preserves default false and passes through object/boolean qld config
  assert.equal(resolvePublicFeedsFlags({}).qld, false);
  const resolved = resolvePublicFeedsFlags({
    publicTruthBaseUrl: "https://pact.tailor.au",
    publicFeeds: { qld: { transit: true, airQuality: true } },
  });
  assert.deepEqual(resolved.qld, { transit: true, airQuality: true });
});

test("QLD Freshness Badges, AQI Color Mapping, and Signed MW formatting", () => {
  assert.equal(formatQldFreshnessBadge("live", null).text, "LIVE");
  assert.equal(formatQldFreshnessBadge("live", "cached-stale").text, "STALE");
  assert.equal(formatQldFreshnessBadge("degraded", null).text, "STALE");
  assert.equal(formatQldFreshnessBadge("reference", null).text, "REF");

  assert.equal(mapAqiToColorHex(1, "Very Good", 18), "#10b981");
  assert.equal(mapAqiToColorHex(2, "Good", 42), "#22c55e");
  assert.equal(mapAqiToColorHex(3, "Fair", 80), "#eab308");
  assert.equal(mapAqiToColorHex(4, "Poor", 120), "#f97316");
  assert.equal(mapAqiToColorHex(5, "Very Poor", 180), "#ef4444");
  assert.equal(mapAqiToColorHex(null, "Unknown", null), "#94a3b8");

  assert.equal(formatSignedMw(412.6), "+413 MW");
  assert.equal(formatSignedMw(-125.2), "-125 MW");
  assert.equal(formatSignedMw(0), "0 MW");
  assert.equal(formatSignedMw(null), "—");
});

test("parseQldSummaryEnvelope parses QLD1 demand, spot price, QNI/Terranora flows, and energy markers", () => {
  const parsed = parseQldSummaryEnvelope({
    mode: "live",
    source: "qld-live-combined",
    fetchedAt: "2026-12-11T08:00:00.000Z",
    staleReason: null,
    attribution: "Queensland Government Open Data & AEMO",
    license: "CC BY 4.0 Queensland Government",
    summary: {
      qld1DemandMw: 6842.4,
      qld1PriceAudMwh: 74.35,
      qniFlowMw: -210.5,
      terranoraFlowMw: 45.2,
      transitVehiclesLive: 1622,
      transitByMode: { rail: 102, ferry: 20, tram: 16, bus: 1484 },
      airStationsLive: 41,
      activeIncidents: 34,
      activeWarnings: 2,
      planningZonesCount: 64,
    },
    items: [
      {
        id: "QLD1",
        qldCategory: "energy",
        kind: "region",
        name: "QLD1 Region",
        fuelType: null,
        capacityMw: null,
        demandMw: 6842.4,
        priceAudMwh: 74.35,
        mwFlow: null,
        lat: -27.4698,
        lon: 153.0251,
      },
      {
        id: "gladstone-ps",
        qldCategory: "energy",
        kind: "generator",
        name: "Gladstone Power Station",
        fuelType: "Coal",
        capacityMw: 1680,
        demandMw: null,
        priceAudMwh: null,
        mwFlow: null,
        lat: -23.854,
        lon: 151.219,
      },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.mode, "live");
  assert.equal(parsed.summary.qld1DemandMw, 6842.4);
  assert.equal(parsed.summary.qld1PriceAudMwh, 74.35);
  assert.equal(parsed.summary.qniFlowMw, -210.5);
  assert.equal(parsed.summary.terranoraFlowMw, 45.2);
  assert.equal(parsed.summary.transitVehiclesLive, 1622);
  assert.equal(parsed.energyMarkers.length, 2);
  assert.match(parsed.energyMarkers[0]!.summaryText, /\$74\.35\/MWh/);
  assert.match(parsed.energyMarkers[1]!.summaryText, /1,680 MW/);
});

test("parseQldTransitEnvelope converts speed m/s to km/h and preserves all 4 SEQ transit modes", () => {
  const parsed = parseQldTransitEnvelope({
    mode: "live",
    source: "translink-seq-gtfsrt",
    fetchedAt: "2026-12-11T08:00:00.000Z",
    staleReason: null,
    attribution: "Queensland Government (TransLink SEQ GTFS-RT)",
    license: "CC BY 4.0 Queensland Government",
    bbox: null,
    totalLiveVehicles: 1622,
    byMode: { rail: 102, ferry: 20, tram: 16, bus: 1484 },
    items: [
      {
        id: "veh-rail-1",
        qldCategory: "transit",
        vehicleId: "EMU-21",
        label: "NGR 21",
        routeId: "BRGC-3811",
        routeShort: "Gold Coast Line",
        mode: "rail",
        lat: -27.465,
        lon: 153.026,
        bearing: 165,
        speedMps: 25,
        timestamp: "2026-12-11T07:59:55Z",
      },
      {
        id: "veh-ferry-1",
        qldCategory: "transit",
        vehicleId: "CC-14",
        label: "CityCat 14",
        routeId: "F1",
        routeShort: "F1",
        mode: "ferry",
        lat: -27.472,
        lon: 153.033,
        bearing: 80,
        speedMps: 10,
        timestamp: "2026-12-11T07:59:50Z",
      },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.totalLiveVehicles, 1622);
  assert.equal(parsed.byMode.rail, 102);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0]!.mode, "rail");
  assert.equal(parsed.items[0]!.routeId, "Gold Coast Line");
  assert.equal(parsed.items[0]!.speedKmh, 90);
  assert.equal(parsed.items[1]!.mode, "ferry");
  assert.equal(parsed.items[1]!.speedKmh, 36);
});

test("parseQldAirQualityEnvelope, parseQldEmergenciesEnvelope, and parseQldPlanningEnvelope map markers & GeoJSON overlays", () => {
  const air = parseQldAirQualityEnvelope({
    mode: "live",
    fetchedAt: "2026-12-11T08:00:00Z",
    staleReason: null,
    items: [
      {
        id: "south-brisbane",
        qldCategory: "air-quality",
        name: "South Brisbane",
        region: "South East Queensland",
        lat: -27.484,
        lon: 153.032,
        aqiIndex: 24,
        aqiRating: 1,
        aqiCategory: "Very Good",
        pm25: 4.8,
        pm10: 12.1,
        ozone: 0.019,
        no2: 0.008,
        so2: null,
        measuredAt: "2026-12-11T07:00:00Z",
        infoUrl: null,
        measurements: [],
      },
    ],
  });
  assert.ok(air);
  assert.equal(air.items.length, 1);
  assert.equal(air.items[0]!.colorHex, "#10b981");
  assert.equal(air.items[0]!.pm25, 4.8);

  const emg = parseQldEmergenciesEnvelope({
    mode: "live",
    fetchedAt: "2026-12-11T08:00:00Z",
    staleReason: null,
    incidentCount: 1,
    warningCount: 1,
    items: [
      {
        id: "qfd-1",
        qldCategory: "emergency",
        kind: "incident",
        sourceAgency: "QFD",
        title: "Vegetation Fire — Scenic Rim",
        level: "Advice",
        summary: "Patrolling",
        lat: -27.98,
        lon: 152.99,
        updatedAt: "2026-12-11T07:50:00Z",
        infoUrl: "https://www.fire.qld.gov.au/",
      },
      {
        id: "bom-1",
        qldCategory: "warning",
        kind: "weather-warning",
        sourceAgency: "BOM",
        title: "Severe Thunderstorm Warning for Southeast Coast",
        level: "Warning",
        summary: "Damaging winds possible",
        lat: null,
        lon: null,
        updatedAt: "2026-12-11T07:45:00Z",
        infoUrl: "https://www.bom.gov.au/qld/warnings/",
      },
    ],
  });
  assert.ok(emg);
  assert.equal(emg.incidents.length, 1);
  assert.equal(emg.warnings.length, 1);
  assert.equal(emg.incidents[0]!.lat, -27.98);
  assert.equal(emg.warnings[0]!.sourceAgency, "BOM");

  const plan = parseQldPlanningEnvelope({
    mode: "live",
    fetchedAt: "2026-12-11T08:00:00Z",
    staleReason: null,
    attribution: "Queensland Government (Spatial Information Queensland)",
    license: "CC BY 4.0 Queensland Government",
    sdaCount: 1,
    pdaCount: 1,
    items: [
      {
        id: "sda-gladstone",
        qldCategory: "planning",
        zoneType: "SDA",
        name: "Gladstone State Development Area",
        status: "Gazetted",
        lgaName: "Gladstone Regional",
        areaHa: 28000,
        gazettedDate: "1993-09-10",
        lat: -23.82,
        lon: 151.18,
        bbox: [151.0, -24.0, 151.3, -23.7],
        geometry: {
          type: "Polygon",
          coordinates: [[[151.1, -23.9], [151.2, -23.9], [151.2, -23.8], [151.1, -23.8], [151.1, -23.9]]],
        },
      },
      {
        id: "pda-northshore",
        qldCategory: "planning",
        zoneType: "PDA",
        name: "Northshore Hamilton PDA",
        status: "Declared",
        lgaName: "Brisbane City",
        areaHa: 304,
        gazettedDate: "2009-03-27",
        lat: -27.44,
        lon: 153.08,
        bbox: [153.06, -27.45, 153.1, -27.43],
        geometry: {
          type: "Polygon",
          coordinates: [[[153.06, -27.45], [153.1, -27.45], [153.1, -27.43], [153.06, -27.43], [153.06, -27.45]]],
        },
      },
    ],
  });
  assert.ok(plan);
  assert.equal(plan.sdaOverlay.id, QLD_PLANNING_SDA_OVERLAY_ID);
  assert.equal(plan.pdaOverlay.id, QLD_PLANNING_PDA_OVERLAY_ID);
  assert.equal(plan.sdaOverlay.data.features.length, 1);
  assert.equal(plan.pdaOverlay.data.features.length, 1);
  assert.equal(plan.sdaOverlay.data.features[0]!.properties?.["name"], "Gladstone State Development Area");
  assert.equal(plan.pdaOverlay.data.features[0]!.properties?.["zoneType"], "PDA");
});

test("Built SDK bundle exports resolveQldPublicFeeds & QLD_REGION_PRESETS and /globe/embed remains free of QLD/teleop bloat", async () => {
  const clientSdkPath = path.join(GLOBE_PACKAGE_ROOT, "dist", "client", "pact-globe-sdk.js");
  assert.equal(fs.existsSync(clientSdkPath), true);
  const mod = (await import(`file://${clientSdkPath.replace(/\\/g, "/")}`)) as Record<string, unknown>;
  assert.equal(typeof mod["resolveQldPublicFeeds"], "function");
  assert.equal(Array.isArray(mod["QLD_REGION_PRESETS"]), true);

  // Confirm globe-app.js contains zero new external origins for QLD data (uses /api/globe/qld* on 'self')
  const globeAppBundle = fs.readFileSync(path.join(GLOBE_PACKAGE_ROOT, "dist", "client", "globe-app.js"), "utf8");
  assert.equal(globeAppBundle.includes("gtfsrt.api.translink.com.au"), false);
  assert.equal(globeAppBundle.includes("apps.des.qld.gov.au"), false);
  assert.equal(globeAppBundle.includes("spatial-gis.information.qld.gov.au"), false);
  assert.equal(globeAppBundle.includes("/api/globe/qld"), true);
});

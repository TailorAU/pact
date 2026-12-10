import assert from "node:assert/strict";
import test from "node:test";
import {
  assertSafeXmlPayload,
  bboxIntersects,
  buildQldEnergySnapshot,
  decodeGtfsRtVehiclePositions,
  filterPlanningZones,
  inferQldTransitMode,
  parseBomQldWarningsRssXml,
  parseQfdBushfireAtomXml,
  parseQldDesiAirQualityXml,
  parseQldPlanningGeoJson,
  parseStrictBbox,
  pointInBbox,
  QLD_FEED_LIMITS,
  sanitizePublicHttpUrl,
  selectPrioritizedTransitVehicles,
  summarizePlanningZone,
} from "../../src/slices/feeds/qld-live.js";

function encodeVarint(value: number | bigint): number[] {
  let n = typeof value === "bigint" ? value : BigInt(value);
  const bytes: number[] = [];
  do {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) {
      b |= 0x80;
    }
    bytes.push(b);
  } while (n > 0n);
  return bytes;
}

function encodeFieldBytes(fieldNum: number, payload: Uint8Array | readonly number[]): number[] {
  const arr = payload instanceof Uint8Array ? [...payload] : [...payload];
  return [...encodeVarint((fieldNum << 3) | 2), ...encodeVarint(arr.length), ...arr];
}

function encodeFieldString(fieldNum: number, text: string): number[] {
  return encodeFieldBytes(fieldNum, new TextEncoder().encode(text));
}

function encodeFieldVarint(fieldNum: number, value: number | bigint): number[] {
  return [...encodeVarint((fieldNum << 3) | 0), ...encodeVarint(value)];
}

function encodeFieldFloat32(fieldNum: number, value: number): number[] {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, value, true);
  return [...encodeVarint((fieldNum << 3) | 5), ...new Uint8Array(buf)];
}

function buildGtfsRtEntity(params: {
  readonly entityId: string;
  readonly routeId?: string;
  readonly vehicleId?: string;
  readonly label?: string;
  readonly lat: number;
  readonly lon: number;
  readonly bearing?: number;
  readonly speedMps?: number;
  readonly timestampSec?: number;
}): number[] {
  const tripFields: number[] = [];
  if (params.routeId) {
    tripFields.push(...encodeFieldString(5, params.routeId));
  }
  const posFields: number[] = [
    ...encodeFieldFloat32(1, params.lat),
    ...encodeFieldFloat32(2, params.lon),
  ];
  if (params.bearing !== undefined) {
    posFields.push(...encodeFieldFloat32(3, params.bearing));
  }
  if (params.speedMps !== undefined) {
    posFields.push(...encodeFieldFloat32(5, params.speedMps));
  }
  const vehDescFields: number[] = [];
  if (params.vehicleId) {
    vehDescFields.push(...encodeFieldString(1, params.vehicleId));
  }
  if (params.label) {
    vehDescFields.push(...encodeFieldString(2, params.label));
  }

  const vpFields: number[] = [];
  if (tripFields.length > 0) {
    vpFields.push(...encodeFieldBytes(1, tripFields));
  }
  vpFields.push(...encodeFieldBytes(2, posFields));
  if (params.timestampSec !== undefined) {
    vpFields.push(...encodeFieldVarint(5, params.timestampSec));
  }
  if (vehDescFields.length > 0) {
    vpFields.push(...encodeFieldBytes(8, vehDescFields));
  }

  const entityFields: number[] = [
    ...encodeFieldString(1, params.entityId),
    ...encodeFieldBytes(4, vpFields),
  ];
  return encodeFieldBytes(2, entityFields);
}

test("GTFS-RT Protobuf wire decoder parses rail, ferry (CityCat & SMBI), G:link tram, and bus vehicles cleanly", () => {
  const header = encodeFieldBytes(1, [...encodeFieldString(1, "2.0"), ...encodeFieldVarint(3, 1796939700)]);
  const pb = new Uint8Array([
    ...header,
    ...buildGtfsRtEntity({
      entityId: "rail-1",
      routeId: "BNFG-5",
      vehicleId: "7DBC12428F13E6FACD8FDFD0866122D3_1E49",
      label: "1E49",
      lat: -27.465,
      lon: 153.026,
      bearing: 42.5,
      speedMps: 18.25,
      timestampSec: 1796939695,
    }),
    ...buildGtfsRtEntity({
      entityId: "ferry-1",
      routeId: "F1-18",
      vehicleId: "D86D5BD7AAF5C603A783FE8A6BF771A6_Neville Bonner",
      label: "Neville Bonner",
      lat: -27.472,
      lon: 153.029,
      bearing: 135,
      speedMps: 9.5,
      timestampSec: 1796939698,
    }),
    ...buildGtfsRtEntity({
      entityId: "ferry-smbi",
      routeId: "SMBI-1",
      vehicleId: "SMBI_1",
      label: "Island Flyer",
      lat: -27.61,
      lon: 153.34,
      timestampSec: 1796939690,
    }),
    ...buildGtfsRtEntity({
      entityId: "tram-1",
      routeId: "L1-32",
      vehicleId: "2184CB9666A227D2C634D2AA676B1B0C_1",
      label: "1",
      lat: -28.0021,
      lon: 153.4285,
      timestampSec: 1796939700,
    }),
    ...buildGtfsRtEntity({
      entityId: "bus-1",
      routeId: "411-4",
      vehicleId: "A7393ED51E387246BB3D6249943091E8_1001",
      label: "1001",
      lat: -27.4924,
      lon: 152.9939,
      timestampSec: 1796939696,
    }),
    ...buildGtfsRtEntity({
      entityId: "bus-2",
      routeId: "M1-1",
      vehicleId: "METRO_01",
      label: "M1",
      lat: -27.478,
      lon: 153.02,
      timestampSec: 1796939699,
    }),
    // Bogus (0,0) GPS fix must be discarded
    ...buildGtfsRtEntity({
      entityId: "bogus-zero",
      routeId: "100-1",
      lat: 0,
      lon: 0,
    }),
    // Duplicate entity ID must be deduplicated
    ...buildGtfsRtEntity({
      entityId: "rail-1",
      routeId: "BNFG-5",
      lat: -27.5,
      lon: 153.1,
    }),
  ]);

  const vehicles = decodeGtfsRtVehiclePositions(pb);
  assert.equal(vehicles.length, 6);

  const rail = vehicles.find((v) => v.id === "qld-transit:rail-1");
  assert.ok(rail);
  assert.equal(rail.mode, "rail");
  assert.equal(rail.routeShort, "BNFG");
  assert.equal(rail.label, "1E49");
  assert.ok(Math.abs(rail.lat - -27.465) < 0.001);
  assert.ok(Math.abs(rail.lon - 153.026) < 0.001);
  assert.equal(rail.bearing, 42.5);
  assert.equal(rail.speedMps, 18.25);
  assert.equal(rail.timestamp, new Date(1796939695 * 1000).toISOString());

  assert.equal(vehicles.find((v) => v.id === "qld-transit:ferry-1")?.mode, "ferry");
  assert.equal(vehicles.find((v) => v.id === "qld-transit:ferry-smbi")?.mode, "ferry");
  assert.equal(vehicles.find((v) => v.id === "qld-transit:tram-1")?.mode, "tram");
  assert.equal(vehicles.find((v) => v.id === "qld-transit:bus-1")?.mode, "bus");
  assert.equal(vehicles.find((v) => v.id === "qld-transit:bus-2")?.mode, "bus");

  // Prioritized selection keeps rail -> ferry -> tram before bus when capped
  const capped = selectPrioritizedTransitVehicles(vehicles, { limit: 5 });
  assert.equal(capped.totalLiveVehicles, 6);
  assert.deepEqual(capped.byMode, { rail: 1, ferry: 2, tram: 1, bus: 2 });
  assert.equal(capped.items.length, 5);
  assert.deepEqual(
    capped.items.slice(0, 4).map((v) => v.mode),
    ["rail", "ferry", "ferry", "tram"],
  );
  assert.equal(capped.items[4]?.mode, "bus");

  // Bbox filter around Gold Coast captures only the Gold Coast tram
  const gcBbox = parseStrictBbox("153.35,-28.10,153.50,-27.90");
  assert.ok(gcBbox);
  const gcFiltered = selectPrioritizedTransitVehicles(vehicles, { bbox: gcBbox });
  assert.equal(gcFiltered.totalLiveVehicles, 1);
  assert.equal(gcFiltered.items[0]?.id, "qld-transit:tram-1");

  // Mode inference direct edge checks
  assert.equal(inferQldTransitMode("L1-32", null, null), "tram");
  assert.equal(inferQldTransitMode("F23-18", null, null), "ferry");
  assert.equal(inferQldTransitMode("CLSH-5", null, null), "rail");
  assert.equal(inferQldTransitMode("333-4", "333", null), "bus");

  // Regression: non-zero Uint8Array byteOffset (pooled Node Buffer / subarray slice) must decode exact float32 coords
  const padded = new Uint8Array(pb.byteLength + 32);
  padded.fill(0xaa);
  padded.set(pb, 16);
  const subSlice = padded.subarray(16, 16 + pb.byteLength);
  assert.equal(subSlice.byteOffset, 16);
  const subVehicles = decodeGtfsRtVehiclePositions(subSlice);
  assert.equal(subVehicles.length, 6);
  const subRail = subVehicles.find((v) => v.id === "qld-transit:rail-1");
  assert.ok(subRail);
  assert.ok(Math.abs(subRail.lat - -27.465) < 0.001);
  assert.ok(Math.abs(subRail.lon - 153.026) < 0.001);
  assert.equal(subRail.bearing, 42.5);
  assert.equal(subRail.speedMps, 18.25);
});

test("GTFS-RT Protobuf decoder rejects empty, oversized, truncated, overlong-varint, and invalid wire payloads", () => {
  assert.throws(() => decodeGtfsRtVehiclePositions(new Uint8Array(0)), /Empty GTFS-RT/);
  assert.throws(
    () => decodeGtfsRtVehiclePositions(new Uint8Array(QLD_FEED_LIMITS.maxProtobufBytes + 1)),
    /exceeded/,
  );
  // Truncated varint (continuation bit set at EOF)
  assert.throws(() => decodeGtfsRtVehiclePositions(new Uint8Array([0x80])), /Truncated protobuf varint/);
  // Overlong varint (> 10 continuation bytes)
  assert.throws(
    () => decodeGtfsRtVehiclePositions(new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01])),
    /Overlong protobuf varint/,
  );
  // Truncated length-delimited field (field 2, wire 2, length 99, only 2 bytes follow)
  assert.throws(() => decodeGtfsRtVehiclePositions(new Uint8Array([0x12, 99, 0x01, 0x02])), /Truncated protobuf length-delimited/);
  // Unsupported wire type 6 (field 1, wire 6 -> tag = (1<<3)|6 = 14)
  assert.throws(() => decodeGtfsRtVehiclePositions(new Uint8Array([14])), /Unsupported protobuf wire type/);
});

test("Strict bbox validator accepts valid WGS84 envelopes and rejects malformed/inverted bounds", () => {
  assert.equal(parseStrictBbox(null), null);
  const bris = parseStrictBbox("152.8,-27.7,153.3,-27.2");
  assert.deepEqual(bris, [152.8, -27.7, 153.3, -27.2]);
  assert.equal(pointInBbox(-27.47, 153.02, bris!), true);
  assert.equal(pointInBbox(-19.26, 146.82, bris!), false);
  assert.equal(bboxIntersects(bris!, [153.0, -27.5, 153.5, -27.0]), true);
  assert.equal(bboxIntersects(bris!, [146.0, -20.0, 147.0, -19.0]), false);

  for (const bad of [
    "",
    "152,-27,153",
    "152,-27,153,-26,0",
    "153,-27.7,152,-27.2", // west >= east
    "152,-27.0,153,-27.5", // south >= north
    "-181,-27,153,-26",
    "152,-91,153,-26",
    "NaN,-27,153,-26",
    "152, -27, 153, -26",
    "152,-27,1e2,-26",
  ]) {
    assert.throws(() => parseStrictBbox(bad), RangeError, `Expected RangeError for bbox '${bad}'`);
  }
});

test("DESI Air Quality XML parser extracts stations, pollutants, single-pass entities, and blocks XXE/DOCTYPE", () => {
  const xml = `<?xml version="1.0"?>
<airdata provider="Department of Environment and Science" state="Queensland" country="Australia">
  <category name="Air Quality" measurementhour="7" measurementdate="2026-12-11">
    <region name="South East Queensland">
      <station name="South Brisbane &amp;amp;lt;test&amp;amp;gt;" information="https://apps.des.qld.gov.au/air-quality/stations/?station=sbr" longitude="153.0321" latitude="-27.4848" measurementhour="7" measurementdate="2026-12-11">
        <measurement name="Particle PM2.5" index="22.4" rating="1" rating_name="Very Good">5.6</measurement>
        <measurement name="Particle PM10" index="44.0" rating="2" rating_name="Good">22.0</measurement>
        <measurement name="Ozone" index="19.5" rating="1" rating_name="Very Good">0.0195</measurement>
        <measurement name="Nitrogen dioxide" index="12.0" rating="1" rating_name="Very Good">0.009</measurement>
        <measurement name="Sulfur dioxide" index="4.0" rating="1" rating_name="Very Good">0.002</measurement>
      </station>
      <station name="Evil URL Station" information="javascript:alert(1)" longitude="151.25" latitude="-23.84" measurementhour="7" measurementdate="2026-12-11">
        <measurement name="Particle PM2.5" index="68.0" rating="3" rating_name="Fair">17.0</measurement>
      </station>
    </region>
  </category>
</airdata>`;

  const stations = parseQldDesiAirQualityXml(xml);
  assert.equal(stations.length, 2);

  const sbr = stations[0]!;
  assert.equal(sbr.id, "qld-air:sbr");
  assert.equal(sbr.region, "South East Queensland");
  assert.equal(sbr.name, "South Brisbane &amp;lt;test&amp;gt;"); // single-pass decode only!
  assert.equal(sbr.aqiRating, 2);
  assert.equal(sbr.aqiCategory, "Good");
  assert.equal(sbr.aqiIndex, 44);
  assert.equal(sbr.pm25, 5.6);
  assert.equal(sbr.pm10, 22);
  assert.equal(sbr.ozone, 0.0195);
  assert.equal(sbr.no2, 0.009);
  assert.equal(sbr.so2, 0.002);
  assert.equal(sbr.measuredAt, "2026-12-11T07:00:00+10:00");
  assert.equal(sbr.infoUrl, "https://apps.des.qld.gov.au/air-quality/stations/?station=sbr");
  assert.equal(sbr.measurements.length, 5);

  const evil = stations[1]!;
  assert.equal(evil.infoUrl, null, "Non-HTTPS javascript: URL must be stripped");
  assert.equal(evil.aqiRating, 3);
  assert.equal(evil.aqiCategory, "Fair");

  // XXE / billion laughs rejected
  assert.throws(
    () =>
      parseQldDesiAirQualityXml(
        '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">]><airdata></airdata>',
      ),
    /Unsafe XML DOCTYPE\/ENTITY/,
  );
  assert.throws(() => assertSafeXmlPayload(""), /Empty XML/);
});

test("QFD Bushfire Atom/GeoRSS and BOM QLD Warnings RSS parsers decode coordinates, severity, URLs, and block XXE", () => {
  const qfdXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:georss="http://www.georss.org/georss" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>QFD-INFO-1</id>
    <title>Information - BOWEN</title>
    <category term="Information"/>
    <updated>2026-12-10T02:11:11+10:00</updated>
    <georss:point>-20.10159 147.94635</georss:point>
    <content>There is a vegetation fire &lt;b&gt;nearby&lt;/b&gt;.</content>
  </entry>
  <entry>
    <id>QFD-EMERG-1</id>
    <title>EMERGENCY WARNING - GLADSTONE</title>
    <category term="Emergency Warning"/>
    <updated>2026-12-10T09:00:00+10:00</updated>
    <georss:polygon>-23.80 151.20 -23.80 151.30 -23.90 151.30 -23.90 151.20</georss:polygon>
    <link href="https://www.fire.qld.gov.au/Current-Incidents"/>
    <content>Leave immediately.</content>
  </entry>
</feed>`;

  const incidents = parseQfdBushfireAtomXml(qfdXml);
  assert.equal(incidents.length, 2);
  // Sorted by severity: Emergency Warning before Information
  assert.equal(incidents[0]?.id, "qfd:qfd-emerg-1");
  assert.equal(incidents[0]?.level, "Emergency Warning");
  assert.equal(incidents[0]?.lat, -23.85);
  assert.equal(incidents[0]?.lon, 151.25);
  assert.equal(incidents[0]?.infoUrl, "https://www.fire.qld.gov.au/Current-Incidents");
  assert.equal(incidents[1]?.id, "qfd:qfd-info-1");
  assert.equal(incidents[1]?.summary, "There is a vegetation fire nearby .");

  const bomXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title>10/07:35 EST Initial Minor Flood Warning for the Lower Condamine River</title>
      <link>http://reg.bom.gov.au/qld/warnings/flood/lower-condamine.shtml</link>
      <pubDate>Wed, 09 Dec 2026 21:35:38 GMT</pubDate>
      <guid isPermaLink="false">http://reg.bom.gov.au/qld/warnings/flood/lower-condamine.shtml</guid>
    </item>
    <item>
      <title>Severe Thunderstorm Warning for Brisbane and Moreton Bay</title>
      <link>https://reg.bom.gov.au/qld/warnings/storm.shtml</link>
      <pubDate>Thu, 10 Dec 2026 03:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

  const warnings = parseBomQldWarningsRssXml(bomXml);
  assert.equal(warnings.length, 2);
  assert.equal(warnings[0]?.qldCategory, "warning");
  assert.equal(warnings[0]?.sourceAgency, "BOM");
  assert.equal(warnings[0]?.level, "Flood Warning");
  assert.equal(warnings[0]?.infoUrl, "https://reg.bom.gov.au/qld/warnings/flood/lower-condamine.shtml");
  assert.ok(warnings[0]?.lat !== null && warnings[0]?.lon !== null);
  assert.equal(warnings[1]?.level, "Severe Warning");
  assert.equal(warnings[1]?.lat, -27.4698);

  assert.throws(() => parseQfdBushfireAtomXml("<!DOCTYPE foo><feed/>"), /Unsafe XML/);
  assert.throws(() => parseBomQldWarningsRssXml("<!ENTITY x 'y'><rss/>"), /Unsafe XML/);
  assert.equal(sanitizePublicHttpUrl("https://127.0.0.1/internal"), null);
  assert.equal(sanitizePublicHttpUrl("http://example.com/plain"), null);

  // Regression: control-char regex must be stateless (no /g lastIndex bleed across calls)
  assert.throws(() => parseStrictBbox("153.0,-27.5,153.1,-27.4\x00"), RangeError);
  assert.equal(sanitizePublicHttpUrl("https://apps.des.qld.gov.au/\nfoo"), null);
  assert.equal(sanitizePublicHttpUrl("https://apps.des.qld.gov.au/\r\nbar"), null);
  assert.throws(() => parseStrictBbox("153.0,-27.5,153.1,-27.4\t"), RangeError);
});

test("Spatial Information Queensland SDA & PDA GeoJSON parser normalizes polygons, computes bbox/centroids, and filters", () => {
  const sdaPayload = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          objectid: 1,
          sda_name: "Bromelton State Development Area \r\n",
          gazdate: 1219968000000,
          sdaareaha: 15610.26,
        },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [152.9, -27.95],
              [153.0, -27.95],
              [153.0, -27.85],
              [152.9, -27.85],
            ],
          ],
        },
      },
    ],
  };

  const pdaPayload = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          objectid: 10,
          pda_name: "Bowen Hills",
          gazetted_date: 1206662400000,
          pda_status: "Declared",
          lga_name: "Brisbane",
        },
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [
              [
                [153.03, -27.45],
                [153.05, -27.45],
                [153.05, -27.43],
                [153.03, -27.43],
                [153.03, -27.45],
              ],
            ],
          ],
        },
      },
    ],
  };

  const sdas = parseQldPlanningGeoJson(sdaPayload, "SDA");
  const pdas = parseQldPlanningGeoJson(pdaPayload, "PDA");
  assert.equal(sdas.length, 1);
  assert.equal(pdas.length, 1);

  const bromelton = sdas[0]!;
  assert.equal(bromelton.id, "qld-sda:1");
  assert.equal(bromelton.name, "Bromelton State Development Area");
  assert.equal(bromelton.gazettedDate, "2008-08-29");
  assert.equal(bromelton.areaHa, 15610.3);
  assert.deepEqual(bromelton.bbox, [152.9, -27.95, 153, -27.85]);
  // Unclosed ring was automatically closed
  assert.equal(bromelton.geometry.type, "Polygon");
  assert.equal(bromelton.geometry.coordinates[0]?.length, 5);

  const bowen = pdas[0]!;
  assert.equal(bowen.id, "qld-pda:10");
  assert.equal(bowen.zoneType, "PDA");
  assert.equal(bowen.lgaName, "Brisbane");
  assert.equal(bowen.status, "Declared");

  const combined = [...sdas, ...pdas];
  const brisOnly = filterPlanningZones(combined, {
    bbox: parseStrictBbox("153.0,-27.5,153.1,-27.4"),
  });
  assert.equal(brisOnly.length, 1);
  assert.equal(brisOnly[0]?.id, "qld-pda:10");

  const sdaOnly = filterPlanningZones(combined, { zoneType: "SDA" });
  assert.equal(sdaOnly.length, 1);
  assert.equal(sdaOnly[0]?.id, "qld-sda:1");

  const summary = summarizePlanningZone(bromelton);
  assert.equal("geometry" in summary, false);
  assert.equal(summary.id, "qld-sda:1");
});

test("buildQldEnergySnapshot computes live QLD1 demand, price, QNI/Terranora flows, and public QLD generator markers", () => {
  const snap = buildQldEnergySnapshot(
    [
      { id: "NSW1", rrp: 90.0, demandMw: 7100 },
      { id: "QLD1", rrp: 62.6, demandMw: 6523.69 },
    ],
    [
      { id: "NSW1-QLD1", mwFlow: 364.89 },
      { id: "N-Q-MNSP1", mwFlow: 25.9 },
    ],
  );

  assert.equal(snap.qld1DemandMw, 6523.7);
  assert.equal(snap.qld1PriceAudMwh, 62.6);
  assert.equal(snap.qniFlowMw, 364.9);
  assert.equal(snap.terranoraFlowMw, 25.9);
  assert.equal(snap.markers.length, 10); // QLD1 node + QNI + Terranora + 7 public QLD generators
  const qldNode = snap.markers.find((m) => m.id === "AU-NEM-QLD1");
  assert.equal(qldNode?.demandMw, 6523.7);
  assert.equal(qldNode?.priceAudMwh, 62.6);
});

export interface EnergyRegionDispatch {
  readonly id: string;
  readonly rrp: number;
  readonly demandMw: number;
}

export interface EnergyInterconnectorDispatch {
  readonly id: string;
  readonly mwFlow: number;
}

export interface EnergyDispatchResult {
  readonly regions: readonly EnergyRegionDispatch[];
  readonly interconnectors: readonly EnergyInterconnectorDispatch[];
}

interface InterventionPair {
  v0?: number;
  v1?: number;
}

function parseCsvRecords(csvText: string): string[][] {
  const text = csvText.startsWith("\uFEFF") ? csvText.slice(1) : csvText;
  const records: string[][] = [];
  let fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && i + 1 < text.length && text[i + 1] === "\n") {
        i += 1;
      }
      fields.push(current.trim());
      if (fields.some((f) => f.length > 0)) {
        records.push(fields);
      }
      fields = [];
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  if (fields.some((f) => f.length > 0)) {
    records.push(fields);
  }
  return records;
}

function parseIntervention(raw: string | undefined): 0 | 1 | null {
  if (raw === "0") {
    return 0;
  }
  if (raw === "1") {
    return 1;
  }
  return null;
}

function parseFiniteNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") {
    return null;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return null;
  }
  return Object.is(n, -0) ? 0 : n;
}

function latestIntervalMap(
  byInterval: Map<string, Map<string, InterventionPair>>,
): Map<string, InterventionPair> {
  let latestKey: string | null = null;
  for (const key of byInterval.keys()) {
    if (latestKey === null || key > latestKey) {
      latestKey = key;
    }
  }
  return latestKey === null ? new Map<string, InterventionPair>() : byInterval.get(latestKey)!;
}

function putIntervalValue(
  byInterval: Map<string, Map<string, InterventionPair>>,
  settlementDate: string,
  entityId: string,
  intervention: 0 | 1,
  value: number,
): void {
  let table = byInterval.get(settlementDate);
  if (!table) {
    table = new Map<string, InterventionPair>();
    byInterval.set(settlementDate, table);
  }
  const bucket = table.get(entityId) ?? {};
  if (intervention === 0) {
    bucket.v0 = value;
  } else {
    bucket.v1 = value;
  }
  table.set(entityId, bucket);
}

/**
 * Parses national energy market DispatchIS CSV archives using exact NER Clause 3.9.3
 * intervention semantics scoped strictly to the latest dispatch interval (REQ-PG-FEEDS-006, DEF-PG-10):
 * - DISPATCH.PRICE.RRP: selects INTERVENTION=0 (settlement pricing) with fallback to 1.
 * - DISPATCH.REGIONSUM.TOTALDEMAND: selects INTERVENTION=1 (physical dispatch outturn) with fallback to 0.
 * - DISPATCH.INTERCONNECTORRES.MWFLOW: selects INTERVENTION=1 (physical dispatch outturn) with fallback to 0.
 * - Emits exactly one row per unique region and one row per unique interconnector (incl. V-S-MNSP1).
 */
export function parseEnergyDispatchNer393(dispatchCsv: string): EnergyDispatchResult {
  const schemas = new Map<string, Map<string, number>>();
  const priceByInterval = new Map<string, Map<string, InterventionPair>>();
  const demandByInterval = new Map<string, Map<string, InterventionPair>>();
  const flowByInterval = new Map<string, Map<string, InterventionPair>>();

  for (const cols of parseCsvRecords(dispatchCsv)) {
    const recType = cols[0];
    if ((recType !== "I" && recType !== "D") || cols.length < 5) {
      continue;
    }
    const tableKey = `${(cols[1] ?? "").toUpperCase()}.${(cols[2] ?? "").toUpperCase()}`;

    if (recType === "I") {
      const colMap = new Map<string, number>();
      for (let i = 4; i < cols.length; i += 1) {
        const colName = cols[i]!.toUpperCase();
        if (colName && !colMap.has(colName)) {
          colMap.set(colName, i);
        }
      }
      schemas.set(tableKey, colMap);
      continue;
    }

    const colMap = schemas.get(tableKey);
    if (!colMap) {
      continue;
    }
    const sdIdx = colMap.get("SETTLEMENTDATE");
    const settlementDate = sdIdx !== undefined ? (cols[sdIdx] ?? "").trim() : "";

    if (tableKey === "DISPATCH.PRICE") {
      const regionIdx = colMap.get("REGIONID");
      const intIdx = colMap.get("INTERVENTION");
      const rrpIdx = colMap.get("RRP");
      if (regionIdx === undefined || intIdx === undefined || rrpIdx === undefined) {
        continue;
      }
      const regionId = (cols[regionIdx] ?? "").trim().toUpperCase();
      const intervention = parseIntervention(cols[intIdx]);
      const rrp = parseFiniteNumber(cols[rrpIdx]);
      if (!regionId || intervention === null || rrp === null) {
        continue;
      }
      putIntervalValue(priceByInterval, settlementDate, regionId, intervention, rrp);
    } else if (tableKey === "DISPATCH.REGIONSUM") {
      const regionIdx = colMap.get("REGIONID");
      const intIdx = colMap.get("INTERVENTION");
      const demandIdx = colMap.get("TOTALDEMAND");
      if (regionIdx === undefined || intIdx === undefined || demandIdx === undefined) {
        continue;
      }
      const regionId = (cols[regionIdx] ?? "").trim().toUpperCase();
      const intervention = parseIntervention(cols[intIdx]);
      const demandMw = parseFiniteNumber(cols[demandIdx]);
      if (!regionId || intervention === null || demandMw === null) {
        continue;
      }
      putIntervalValue(demandByInterval, settlementDate, regionId, intervention, demandMw);
    } else if (tableKey === "DISPATCH.INTERCONNECTORRES") {
      const icIdx = colMap.get("INTERCONNECTORID");
      const intIdx = colMap.get("INTERVENTION");
      const mwIdx = colMap.get("MWFLOW");
      if (icIdx === undefined || intIdx === undefined || mwIdx === undefined) {
        continue;
      }
      const interconnectorId = (cols[icIdx] ?? "").trim().toUpperCase();
      const intervention = parseIntervention(cols[intIdx]);
      const mwFlow = parseFiniteNumber(cols[mwIdx]);
      if (!interconnectorId || intervention === null || mwFlow === null) {
        continue;
      }
      putIntervalValue(flowByInterval, settlementDate, interconnectorId, intervention, mwFlow);
    }
  }

  const priceByRegion = latestIntervalMap(priceByInterval);
  const demandByRegion = latestIntervalMap(demandByInterval);
  const flowByInterconnector = latestIntervalMap(flowByInterval);

  const allRegionIds = [...new Set([...priceByRegion.keys(), ...demandByRegion.keys()])].sort();
  const regions: EnergyRegionDispatch[] = allRegionIds.map((id) => {
    const p = priceByRegion.get(id);
    const d = demandByRegion.get(id);
    const rrp = p?.v0 ?? p?.v1 ?? 0;
    const demandMw = d?.v1 ?? d?.v0 ?? 0;
    return { id, rrp, demandMw };
  });

  const interconnectors: EnergyInterconnectorDispatch[] = [...flowByInterconnector.keys()]
    .sort()
    .map((id) => {
      const f = flowByInterconnector.get(id)!;
      const mwFlow = f.v1 ?? f.v0 ?? 0;
      return { id, mwFlow };
    });

  return { regions, interconnectors };
}

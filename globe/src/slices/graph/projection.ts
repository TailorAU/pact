import type { EpistemicRecordInput, ProjectedNode4D } from "../../ports/epistemic-graph.js";
import { resolveAuthorityHeadquarters } from "./authority-hq.js";
import { resolveEpistemicVisualStyle } from "./epistemics.js";

const ISO_DATE_RE =
  /^([+-]?\d{4,6}|-\d{1,3})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d+))?([Zz]|[+-]([01]\d|2[0-3]):([0-5]\d))?)?$/;

/**
 * Strictly parses ISO-8601 historical and modern dates in UTC (REQ-PG-GRAPH-001):
 * - Preserves pre-1900 and BCE dates accurately without JS two-digit year quirks or local-TZ drift.
 * - Rejects invalid calendar dates (e.g. 2023-02-29, 1900-02-29, 2024-04-31) and malformed strings
 *   with RangeError rather than silently rolling over or returning 1970-01-01.
 */
export function parseEffectiveTimestampMs(effectiveAt: string): number {
  const trimmed = effectiveAt.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid ISO-8601 effectiveAt date: '${effectiveAt}'`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour = match[4] ? Number(match[4]) : 0;
  const minute = match[5] ? Number(match[5]) : 0;
  const second = match[6] ? Number(match[6]) : 0;
  const ms = match[7] ? Number(match[7].slice(0, 3).padEnd(3, "0")) : 0;

  const dt = new Date(0);
  dt.setUTCFullYear(year, month, day);
  dt.setUTCHours(hour, minute, second, ms);

  if (
    !Number.isFinite(dt.getTime()) ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month ||
    dt.getUTCDate() !== day
  ) {
    throw new RangeError(`Non-existent proleptic Gregorian calendar date: '${effectiveAt}'`);
  }

  const tz = match[8];
  if (tz && tz.toUpperCase() !== "Z") {
    const sign = tz.startsWith("-") ? -1 : 1;
    const tzHours = Number(match[9]);
    const tzMins = Number(match[10]);
    const offsetMs = sign * (tzHours * 60 + tzMins) * 60_000;
    return dt.getTime() - offsetMs;
  }

  return dt.getTime();
}

/**
 * Computes deterministic, order-independent topological Z depth using Tarjan's SCC condensation
 * (REQ-PG-GRAPH-001):
 * - Root nodes (zero in-graph dependencies) receive Z = 0.
 * - Non-cyclic dependent nodes receive max(parent Z) + 1.
 * - Strongly connected components (cycles) are condensed in sorted ID order and assigned the
 *   condensation-DAG depth (max external parent SCC Z + 1, or 0 if no external parents) so no cycle
 *   node or downstream dependent can ever fall below any transitive ancestor.
 */
function computeTopologicalZDepths(records: readonly EpistemicRecordInput[]): Map<string, number> {
  const byId = new Map<string, EpistemicRecordInput>();
  for (const rec of records) {
    if (byId.has(rec.id)) {
      throw new Error(`Duplicate epistemic record id: '${rec.id}'`);
    }
    byId.set(rec.id, rec);
  }

  const sortedIds = [...byId.keys()].sort();
  const parentsOf = new Map<string, readonly string[]>();
  for (const id of sortedIds) {
    const rec = byId.get(id)!;
    const validParents = [...new Set(rec.dependsOn)].filter((dep) => dep !== id && byId.has(dep)).sort();
    parentsOf.set(id, validParents);
  }

  // Tarjan's SCC algorithm over dependency edges (id -> parent)
  let nextIndex = 0;
  const indexMap = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  const nodeToScc = new Map<string, number>();

  function strongConnect(v: string): void {
    indexMap.set(v, nextIndex);
    lowLink.set(v, nextIndex);
    nextIndex += 1;
    stack.push(v);
    onStack.add(v);

    for (const parent of parentsOf.get(v) ?? []) {
      if (!indexMap.has(parent)) {
        strongConnect(parent);
        lowLink.set(v, Math.min(lowLink.get(v)!, lowLink.get(parent)!));
      } else if (onStack.has(parent)) {
        lowLink.set(v, Math.min(lowLink.get(v)!, indexMap.get(parent)!));
      }
    }

    if (lowLink.get(v) === indexMap.get(v)) {
      const sccIdx = sccs.length;
      const members: string[] = [];
      while (stack.length > 0) {
        const w = stack.pop()!;
        onStack.delete(w);
        nodeToScc.set(w, sccIdx);
        members.push(w);
        if (w === v) {
          break;
        }
      }
      sccs.push(members);
    }
  }

  for (const id of sortedIds) {
    if (!indexMap.has(id)) {
      strongConnect(id);
    }
  }

  // Tarjan emits SCCs in reverse topological order of outgoing edges (parents before children!).
  const sccDepth = new Map<number, number>();
  for (let sccIdx = 0; sccIdx < sccs.length; sccIdx += 1) {
    let maxExternalParentZ = -1;
    for (const member of sccs[sccIdx]!) {
      for (const parent of parentsOf.get(member) ?? []) {
        const parentScc = nodeToScc.get(parent)!;
        if (parentScc !== sccIdx) {
          const pZ = sccDepth.get(parentScc) ?? 0;
          if (pZ > maxExternalParentZ) {
            maxExternalParentZ = pZ;
          }
        }
      }
    }
    sccDepth.set(sccIdx, maxExternalParentZ + 1);
  }

  const result = new Map<string, number>();
  for (const id of sortedIds) {
    result.set(id, sccDepth.get(nodeToScc.get(id)!) ?? 0);
  }
  return result;
}

export function projectEpistemicGraph4D(records: readonly EpistemicRecordInput[]): readonly ProjectedNode4D[] {
  const zDepths = computeTopologicalZDepths(records);

  return records.map((rec) => {
    const isInherentlyPlaceless = rec.kind === "axiom" || rec.kind === "compact";
    const authorityHq = isInherentlyPlaceless
      ? null
      : resolveAuthorityHeadquarters(rec.title, rec.jurisdiction, rec.authorityHint);
    const placeless = isInherentlyPlaceless || authorityHq === null;
    const style = resolveEpistemicVisualStyle(
      rec.consensusState,
      rec.epistemicTier,
      rec.isStaticFixture === true,
      rec.kind,
    );

    return {
      id: rec.id,
      jurisdiction: rec.jurisdiction,
      consensusState: style.consensusState,
      epistemicTier: style.epistemicTier,
      x: placeless ? null : authorityHq.lon,
      y: placeless ? null : authorityHq.lat,
      z: zDepths.get(rec.id) ?? 0,
      effectiveTimestampMs: parseEffectiveTimestampMs(rec.effectiveAt),
      placeless,
      authorityHq,
      badge: style.badge,
      shaderColorHex: style.shaderColorHex,
      tierColorHex: style.tierColorHex,
      dashedEdge: style.dashedEdge,
    };
  });
}

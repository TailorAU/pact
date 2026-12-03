import { NotImplementedSliceError } from "../../ports/errors.js";
import type {
  AuthorityHeadquarters,
  EpistemicGraphFilter,
  EpistemicGraphSnapshot,
  EpistemicRecordInput,
  OverviewPlacement,
  ProjectedNode4D,
} from "../../ports/epistemic-graph.js";

export function projectEpistemicGraph4D(
  _records: readonly EpistemicRecordInput[],
): readonly ProjectedNode4D[] {
  throw new NotImplementedSliceError("REQ-PG-GRAPH-001", "slices/graph/coord-projection");
}

export function resolveAuthorityHeadquarters(
  _title: string,
  _jurisdiction: string,
): AuthorityHeadquarters | null {
  throw new NotImplementedSliceError("REQ-PG-GRAPH-002", "slices/graph/authority-hq");
}

export function partitionGroundAndUniversalAxioms(
  _nodes: readonly ProjectedNode4D[],
): { readonly ground: readonly ProjectedNode4D[]; readonly universalAxioms: readonly ProjectedNode4D[] } {
  throw new NotImplementedSliceError("REQ-PG-GRAPH-003", "slices/graph/universal-axioms");
}

export function filterEpistemicSnapshot(
  _nodes: readonly ProjectedNode4D[],
  _edges: readonly { readonly from: string; readonly to: string }[],
  _filter: EpistemicGraphFilter,
): EpistemicGraphSnapshot {
  throw new NotImplementedSliceError("REQ-PG-GRAPH-004", "slices/graph/epistemic-stats");
}

export function computeTimeScrubberCutoff(_sliderPosition: number, _resetLive: boolean): number {
  throw new NotImplementedSliceError("REQ-PG-GRAPH-005", "slices/graph/time-scrubber");
}

export function layoutDenseJurisdictionPillar(
  _nodes: readonly ProjectedNode4D[],
  _zoom: number,
): readonly OverviewPlacement[] {
  throw new NotImplementedSliceError("REQ-PG-GRAPH-006", "slices/graph/pillar-clustering");
}

export function getNeutralStackTerminology(): {
  readonly surfaceName: string;
  readonly layers: readonly string[];
} {
  throw new NotImplementedSliceError("REQ-PG-GRAPH-007", "slices/graph/terminology");
}

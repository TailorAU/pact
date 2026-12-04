export type EpistemicConsensusState =
  | "proposed"
  | "open"
  | "contested"
  | "aligned"
  | "verified"
  | "reference";

export type EpistemicTier =
  | "empirical"
  | "institutional"
  | "interpretive"
  | "conjecture"
  | "convention"
  | "practice"
  | "policy"
  | "frontier";

export interface AuthorityHeadquarters {
  readonly body: string;
  readonly city: string;
  readonly lon: number;
  readonly lat: number;
}

export interface EpistemicRecordInput {
  readonly id: string;
  readonly kind: "legislation" | "standard" | "claim" | "axiom" | "compact" | "reference";
  readonly title: string;
  readonly jurisdiction: string;
  readonly epistemicTier: EpistemicTier;
  readonly consensusState: EpistemicConsensusState;
  readonly effectiveAt: string;
  readonly dependsOn: readonly string[];
  readonly isStaticFixture?: boolean;
  readonly authorityHint?: string;
}

export interface ProjectedNode4D {
  readonly id: string;
  readonly jurisdiction?: string;
  readonly consensusState?: EpistemicConsensusState;
  readonly epistemicTier?: EpistemicTier;
  readonly x: number | null;
  readonly y: number | null;
  readonly z: number;
  readonly effectiveTimestampMs: number;
  readonly placeless: boolean;
  readonly authorityHq: AuthorityHeadquarters | null;
  readonly badge: string;
  readonly shaderColorHex: string;
  readonly tierColorHex?: string;
  readonly dashedEdge: boolean;
}

export interface EpistemicGraphFilter {
  readonly jurisdiction?: string;
  /** Cutoff timestamp in ms; Number.POSITIVE_INFINITY represents Live (All T). */
  readonly maxEffectiveTimestampMs: number;
}

export interface EpistemicGraphSnapshot {
  readonly groundNodes: readonly ProjectedNode4D[];
  readonly universalAxioms: readonly ProjectedNode4D[];
  readonly visibleNodeCount: number;
  readonly visibleEdgeCount: number;
}

export interface OverviewPlacement {
  readonly id: string;
  readonly screenX: number;
  readonly screenY: number;
  readonly clusterCount: number;
}

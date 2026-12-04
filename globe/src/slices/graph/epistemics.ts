import type { EpistemicConsensusState, EpistemicTier } from "../../ports/epistemic-graph.js";

export interface EpistemicVisualStyle {
  readonly badge: EpistemicConsensusState;
  readonly consensusState: EpistemicConsensusState;
  readonly epistemicTier: EpistemicTier;
  readonly shaderColorHex: string;
  readonly tierColorHex: string;
  readonly dashedEdge: boolean;
}

/**
 * Orthogonal consensus-state palette per docs/extensions/epistemics.md §2 (REQ-PG-GRAPH-004).
 */
export const EPISTEMIC_STATE_PALETTE: Readonly<Record<EpistemicConsensusState, string>> = {
  verified: "#10b981",
  aligned: "#22d3ee",
  open: "#3b82f6",
  proposed: "#a855f7",
  contested: "#ef4444",
  reference: "#64748b",
};

/**
 * Orthogonal epistemic-tier palette covering all 8 tiers from docs/extensions/epistemics.md §3.
 */
export const EPISTEMIC_TIER_PALETTE: Readonly<Record<EpistemicTier, string>> = {
  empirical: "#0ea5e9",
  institutional: "#14b8a6",
  interpretive: "#f59e0b",
  conjecture: "#ec4899",
  convention: "#6366f1",
  practice: "#84cc16",
  policy: "#06b6d4",
  frontier: "#f97316",
};

/**
 * Combined deterministic swatch palette shared between WebGL2 shaders and 4D dock legend swatches.
 */
export const EPISTEMIC_LEGEND_PALETTE = {
  ...EPISTEMIC_TIER_PALETTE,
  ...EPISTEMIC_STATE_PALETTE,
} as const;

/**
 * Maps orthogonal au.tailor.pact/epistemics consensus state & tier onto deterministic UI badges
 * and shader colors without allowing epistemicTier to clobber consensusState (e.g. "proposed")
 * and locking static reference fixtures strictly to "reference" (NEVER "verified").
 */
export function resolveEpistemicVisualStyle(
  consensusState: EpistemicConsensusState,
  epistemicTier: EpistemicTier,
  isStaticFixture: boolean,
  kind: string,
): EpistemicVisualStyle {
  const tierColorHex = EPISTEMIC_TIER_PALETTE[epistemicTier];

  if (isStaticFixture || kind === "reference" || consensusState === "reference") {
    return {
      badge: "reference",
      consensusState: "reference",
      epistemicTier,
      shaderColorHex: EPISTEMIC_STATE_PALETTE.reference,
      tierColorHex,
      dashedEdge: false,
    };
  }

  return {
    badge: consensusState,
    consensusState,
    epistemicTier,
    shaderColorHex: EPISTEMIC_STATE_PALETTE[consensusState],
    tierColorHex,
    dashedEdge: consensusState === "contested" || epistemicTier === "conjecture" || epistemicTier === "frontier",
  };
}

import type { AuthorityHeadquarters, EpistemicConsensusState, EpistemicTier } from "./epistemic-graph.js";

export interface PublicTruthItem {
  readonly id: string;
  readonly kind: "legislation" | "standard" | "claim" | "axiom" | "compact" | "reference";
  readonly title: string;
  readonly jurisdiction: string;
  readonly epistemic_tier: EpistemicTier;
  readonly consensus_state: EpistemicConsensusState;
  readonly effective_at: string;
  readonly z_depth: number;
  readonly authority_hq: AuthorityHeadquarters | null;
  readonly prev_hash: string | null;
  readonly content_digest: string;
  readonly depends_on?: readonly string[];
  readonly source_url?: string;
}

export interface PublicTruthQuery {
  readonly jurisdiction?: string;
  readonly kind?: PublicTruthItem["kind"];
  readonly asOf?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface PublicTruthResponse {
  readonly items: readonly PublicTruthItem[];
  readonly nextCursor: string | null;
  readonly total: number;
}

export interface CitationResponse {
  readonly citation: PublicTruthItem;
  readonly retrieved_at: string;
}

export interface PactAuthorizationProof {
  readonly type: string;
  readonly principal_id: string;
  readonly credential_id: string;
  readonly challenge_nonce: string;
  readonly verifier_id?: string;
  readonly verifier_signed_nonce?: boolean;
  readonly asserted_at: string;
  readonly signature: string;
  readonly alg: string;
  readonly alg_version: string;
  readonly payload_hash?: string;
  readonly scope?: string;
  readonly effect_class?: "internal-reversible" | "external-irreversible";
}

export interface SeamVerifyRequest {
  readonly seam_id: string;
  readonly local_loom_ref: string;
  readonly local_fabric_ref: string;
  readonly remote_loom_ref: string;
  readonly remote_fabric_ref: string;
  readonly scope: readonly string[];
  readonly status: "proposed" | "active" | "suspended" | "revoked";
  readonly local_proof: PactAuthorizationProof;
  readonly remote_proof: PactAuthorizationProof;
  readonly local_mandate?: Record<string, unknown>;
  readonly remote_mandate?: Record<string, unknown>;
}

export interface PactErrorDetail {
  readonly code: string;
  readonly description: string;
  readonly metadata?: Record<string, unknown>;
}

export interface PactErrorEnvelope {
  readonly errors: readonly PactErrorDetail[];
}

export interface SeamVerifyOutcome {
  readonly statusCode: 200 | 400 | 403;
  readonly body:
    | {
        readonly verified: true;
        readonly seam_id: string;
        readonly local_loom_ref: string;
        readonly local_fabric_ref: string;
        readonly remote_loom_ref: string;
        readonly remote_fabric_ref: string;
        readonly verified_at: string;
      }
    | PactErrorEnvelope;
}

export interface IPactClient {
  queryTruth(query: PublicTruthQuery): Promise<PublicTruthResponse>;
  getCitation(id: string): Promise<CitationResponse | null>;
  verifySeam(manifest: unknown): Promise<SeamVerifyOutcome>;
}

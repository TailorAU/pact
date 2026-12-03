import { NotImplementedSliceError } from "../../ports/errors.js";
import type {
  CitationResponse,
  PublicTruthQuery,
  PublicTruthResponse,
  SeamVerifyOutcome,
} from "../../ports/pact-client.js";

export async function queryPublicTruthEndpoint(_query: PublicTruthQuery): Promise<PublicTruthResponse> {
  throw new NotImplementedSliceError("REQ-PG-PACT-001", "slices/pact/public-truth-api");
}

export async function getPublicCitationEndpoint(_citationId: string): Promise<CitationResponse | null> {
  throw new NotImplementedSliceError("REQ-PG-PACT-001", "slices/pact/public-truth-api");
}

export async function verifySeamManifestEndpoint(_manifest: unknown): Promise<SeamVerifyOutcome> {
  throw new NotImplementedSliceError("REQ-PG-PACT-002", "slices/pact/seam-verifier");
}

export function validateGlobePactBoundaryPayload(_schemaId: string, _payload: unknown): {
  readonly valid: boolean;
  readonly statusCode: 200 | 400;
  readonly rejectedPrivateData: boolean;
} {
  throw new NotImplementedSliceError("REQ-PG-PACT-003", "slices/pact/v23-conformance");
}

export interface NeutralStackTerminology {
  readonly surfaceName: "PACT Globe";
  readonly layers: readonly string[];
}

/**
 * Locked neutral 0D-to-4D + strict Fabric-to-Fabric Seam stack terminology (REQ-PG-GRAPH-007).
 */
export function getNeutralStackTerminology(): NeutralStackTerminology {
  return {
    surfaceName: "PACT Globe",
    layers: ["PACT Globe", "Loom", "Fabric", "Thread", "Strand", "Stitch", "Seam"],
  };
}

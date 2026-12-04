import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => void;

const SHORT_SCHEMA_ID_MAP: ReadonlyMap<string, string> = new Map<string, string>([
  ["public-truth-item", "https://pact-spec.dev/schemas/globe/v1/public-truth-item.schema.json"],
  ["public-truth-response", "https://pact-spec.dev/schemas/globe/v1/public-truth-response.schema.json"],
  ["citation-response", "https://pact-spec.dev/schemas/globe/v1/citation-response.schema.json"],
  ["seam-verify-request", "https://pact-spec.dev/schemas/globe/v1/seam-verify-request.schema.json"],
  ["seam-verify-response", "https://pact-spec.dev/schemas/globe/v1/seam-verify-response.schema.json"],
  ["embed-postmessage", "https://pact-spec.dev/schemas/globe/v1/embed-postmessage.schema.json"],
  ["telemetry-envelope", "https://pact-spec.dev/schemas/globe/v1/telemetry-envelope.schema.json"],
  ["authorization-proof", "https://pact-spec.dev/schemas/v2.3/authorization-proof.json"],
  ["mandate", "https://pact-spec.dev/schemas/v2.3/mandate.json"],
  ["error-response", "https://pact-spec.dev/schemas/v2.0/error-response.json"],
]);

const PRIVATE_KEY_NORMALIZED_RE =
  /(?:^|_)(?:private|hman|tenants?|secrets?|passwords?|passwd|credentials|tenant_credential|bearer|cookies?|session_token|access_token|refresh_token|api_key|fabric_body|fabric_document|strand_body|thread_content|voice_template)(?:$|_)/;
const HMAN_VALUE_RE = /\.hman(?=$|[^a-z0-9_])/i;
const PEM_MARKER_PREFIX = "-----" + "BEGIN ";
const PEM_MARKER_MID = "PRIVATE KEY";
const PEM_MARKER_END = "-----";
const MAX_INSPECT_DEPTH = 64;
const MAX_INSPECT_NODES = 10_000;

function normalizeKeyForPrivacyScan(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_");
}

function containsSensitiveString(value: string): boolean {
  if (HMAN_VALUE_RE.test(value)) {
    return true;
  }
  const start = value.indexOf(PEM_MARKER_PREFIX);
  if (start !== -1) {
    const mid = value.indexOf(PEM_MARKER_MID, start + PEM_MARKER_PREFIX.length);
    if (mid !== -1 && value.indexOf(PEM_MARKER_END, mid + PEM_MARKER_MID.length) !== -1) {
      return true;
    }
  }
  return false;
}

function resolveSchemaRoots(): { readonly repoRoot: string; readonly globeRoot: string } {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    const v23Dir = path.join(cursor, "spec", "v2.3", "schemas");
    const globeSchemasDir = path.join(cursor, "globe", "schemas");
    if (fs.existsSync(v23Dir) && fs.existsSync(globeSchemasDir)) {
      return { repoRoot: cursor, globeRoot: path.join(cursor, "globe") };
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  throw new Error("Unable to locate spec/v2.3/schemas and globe/schemas directories");
}

let cachedRegistry: { readonly ajv: Ajv2020; readonly registeredIds: ReadonlySet<string> } | null = null;

function getPactGlobeRegistry(): { readonly ajv: Ajv2020; readonly registeredIds: ReadonlySet<string> } {
  if (cachedRegistry) {
    return cachedRegistry;
  }
  const { repoRoot, globeRoot } = resolveSchemaRoots();
  const v23Dir = path.join(repoRoot, "spec", "v2.3", "schemas");
  const globeSchemasDir = path.join(globeRoot, "schemas");

  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  addFormats(ajv);
  const registeredIds = new Set<string>();

  for (const fname of fs.readdirSync(v23Dir).filter((f) => f.endsWith(".json")).sort()) {
    const schema = JSON.parse(fs.readFileSync(path.join(v23Dir, fname), "utf8")) as Record<string, unknown>;
    ajv.addSchema(schema);
    if (typeof schema["$id"] === "string") {
      registeredIds.add(schema["$id"]);
    }
  }
  for (const fname of fs.readdirSync(globeSchemasDir).filter((f) => f.endsWith(".json")).sort()) {
    const schema = JSON.parse(fs.readFileSync(path.join(globeSchemasDir, fname), "utf8")) as Record<string, unknown>;
    ajv.addSchema(schema);
    if (typeof schema["$id"] === "string") {
      registeredIds.add(schema["$id"]);
    }
  }

  cachedRegistry = { ajv, registeredIds };
  return cachedRegistry;
}

export function getPactGlobeAjv(): Ajv2020 {
  return getPactGlobeRegistry().ajv;
}

export function getCompiledPactSchema(schemaId: string): ValidateFunction | null {
  if (typeof schemaId !== "string" || !schemaId) {
    return null;
  }
  const canonicalId = SHORT_SCHEMA_ID_MAP.get(schemaId) ?? schemaId;
  const { ajv, registeredIds } = getPactGlobeRegistry();
  if (!registeredIds.has(canonicalId)) {
    return null;
  }
  return ajv.getSchema(canonicalId) ?? null;
}

/**
 * Recursively inspects any inbound payload (including nested proof/mandate constraint envelopes)
 * for private Loom Fabric documents, personal .HMAN records, or tenant credentials (REQ-PG-PACT-003).
 * Fails closed on non-plain object containers (Map/Set/custom prototypes), cycles, depth > 64,
 * or node budget > 10,000 (preventing exponential DAG DoS).
 */
export function containsPrivateTenantData(payload: unknown): boolean {
  const activePath = new Set<object>();
  let visitedNodes = 0;

  function scan(node: unknown, depth: number): boolean {
    visitedNodes += 1;
    if (depth > MAX_INSPECT_DEPTH || visitedNodes > MAX_INSPECT_NODES) {
      return true;
    }
    if (node === null || node === undefined) {
      return false;
    }
    if (typeof node === "string") {
      return containsSensitiveString(node);
    }
    if (typeof node !== "object") {
      return false;
    }

    const obj = node as object;
    if (activePath.has(obj)) {
      return true;
    }
    activePath.add(obj);
    try {
      if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i += 1) {
          if (scan(obj[i], depth + 1)) {
            return true;
          }
        }
        return false;
      }

      const proto = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) {
        return true;
      }

      const keys = Reflect.ownKeys(obj);
      for (const key of keys) {
        if (typeof key !== "string") {
          return true;
        }
        const normalizedKey = normalizeKeyForPrivacyScan(key);
        if (PRIVATE_KEY_NORMALIZED_RE.test(normalizedKey)) {
          return true;
        }
        if (scan((obj as Record<string, unknown>)[key], depth + 1)) {
          return true;
        }
      }
      return false;
    } finally {
      activePath.delete(obj);
    }
  }

  try {
    return scan(payload, 0);
  } catch {
    return true;
  }
}

export interface BoundaryValidationResult {
  readonly valid: boolean;
  readonly statusCode: 200 | 400;
  readonly rejectedPrivateData: boolean;
  readonly errors: readonly string[];
}

/**
 * Validates any Globe/PACT API boundary payload against spec/v2.3/schemas/*.json and
 * globe/schemas/*.schema.json while deeply rejecting private Loom Fabric, .HMAN, or tenant fields
 * (REQ-PG-PACT-003).
 */
export function validateGlobePactBoundaryPayload(
  schemaId: string,
  payload: unknown,
): BoundaryValidationResult {
  if (containsPrivateTenantData(payload)) {
    return {
      valid: false,
      statusCode: 400,
      rejectedPrivateData: true,
      errors: ["Payload contains forbidden private Loom Fabric, .HMAN, or tenant credential data"],
    };
  }

  const validator = getCompiledPactSchema(schemaId);
  if (!validator) {
    return {
      valid: false,
      statusCode: 400,
      rejectedPrivateData: false,
      errors: [`Unknown PACT Globe schema '${String(schemaId)}'`],
    };
  }

  const ok = validator(payload);
  if (!ok) {
    const errors = (validator.errors ?? []).map(
      (e) => `${e.instancePath || "/"}: ${e.message ?? "schema validation failed"}`,
    );
    return {
      valid: false,
      statusCode: 400,
      rejectedPrivateData: false,
      errors: errors.length > 0 ? errors : ["Schema validation failed"],
    };
  }

  const canonicalId = SHORT_SCHEMA_ID_MAP.get(schemaId) ?? schemaId;
  if (
    canonicalId === SHORT_SCHEMA_ID_MAP.get("seam-verify-request") &&
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload)
  ) {
    const rec = payload as Record<string, unknown>;
    if (rec["local_loom_ref"] === rec["remote_loom_ref"]) {
      return {
        valid: false,
        statusCode: 400,
        rejectedPrivateData: false,
        errors: ["Seam must link two distinct Looms (local_loom_ref !== remote_loom_ref)"],
      };
    }
    if (rec["local_fabric_ref"] === rec["remote_fabric_ref"]) {
      return {
        valid: false,
        statusCode: 400,
        rejectedPrivateData: false,
        errors: ["Seam must link two distinct Fabrics (local_fabric_ref !== remote_fabric_ref)"],
      };
    }
  }

  return {
    valid: true,
    statusCode: 200,
    rejectedPrivateData: false,
    errors: [],
  };
}

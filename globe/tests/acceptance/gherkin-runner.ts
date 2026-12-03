import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NotImplementedSliceError } from "../../src/ports/errors.js";

export interface ParsedFeatureScenario {
  readonly reqId: string;
  readonly file: string;
  readonly line: number;
  readonly title: string;
  readonly steps: readonly string[];
}

export interface FeatureHashCheckResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly verifiedFiles: number;
}

export type ScenarioBinding = (scenario: ParsedFeatureScenario) => Promise<void> | void;

export interface AcceptanceRunSummary {
  readonly total: number;
  readonly bound: number;
  readonly doneCount: number;
  readonly donePassed: number;
  readonly doneFailed: readonly { readonly reqId: string; readonly error: string }[];
  readonly unknownDoneReqs: readonly string[];
  readonly redPendingCount: number;
  readonly unexpectedRedErrors: readonly { readonly reqId: string; readonly error: string }[];
  readonly unexpectedXpass: readonly string[];
  readonly unboundReqs: readonly string[];
  readonly orphanBindings: readonly string[];
  readonly byArea: Readonly<Record<string, { readonly total: number; readonly done: number; readonly redPending: number }>>;
}

const REQ_TAG_RE = /^REQ-PG-[A-Z]+-\d{3}$/;
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
// Compiled files live at globe/dist/tests/acceptance/; source files live at globe/tests/acceptance/.
export const GLOBE_PACKAGE_ROOT =
  path.basename(path.resolve(THIS_DIR, "..", "..")) === "dist"
    ? path.resolve(THIS_DIR, "..", "..", "..")
    : path.resolve(THIS_DIR, "..", "..");
export const REPO_ROOT = path.resolve(GLOBE_PACKAGE_ROOT, "..");
export const STAGE2_ACCEPTANCE_DIR = path.join(REPO_ROOT, "docs", "globe", "stage2", "acceptance");
export const ACCEPTANCE_META_DIR = path.join(GLOBE_PACKAGE_ROOT, "tests", "acceptance");

export function sha256CanonicalLf(filePath: string): string {
  const raw = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function verifyPinnedFeatureHashes(
  acceptanceDir: string = STAGE2_ACCEPTANCE_DIR,
  hashManifestPath: string = path.join(ACCEPTANCE_META_DIR, "feature-hashes.tsv"),
): FeatureHashCheckResult {
  const errors: string[] = [];
  if (!fs.existsSync(hashManifestPath)) {
    return { ok: false, errors: [`Missing feature-hashes.tsv at ${hashManifestPath}`], verifiedFiles: 0 };
  }

  const lines = fs
    .readFileSync(hashManifestPath, "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((ln) => ln.trim().length > 0);

  if (lines[0] !== "file\tsha256") {
    errors.push(`Invalid header in feature-hashes.tsv: expected 'file\\tsha256', got '${lines[0] ?? ""}'`);
  }

  const pinned = new Map<string, string>();
  for (const row of lines.slice(1)) {
    const parts = row.split("\t");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      errors.push(`Malformed row in feature-hashes.tsv: ${row}`);
      continue;
    }
    if (pinned.has(parts[0])) {
      errors.push(`Duplicate filename in feature-hashes.tsv: ${parts[0]}`);
      continue;
    }
    pinned.set(parts[0], parts[1]);
  }

  const diskFiles = fs
    .readdirSync(acceptanceDir)
    .filter((name) => name.endsWith(".feature"))
    .sort();

  for (const fname of diskFiles) {
    const expectedHash = pinned.get(fname);
    if (!expectedHash) {
      errors.push(`Unpinned .feature file on disk: ${fname}`);
      continue;
    }
    const actualHash = sha256CanonicalLf(path.join(acceptanceDir, fname));
    if (actualHash !== expectedHash) {
      errors.push(`SHA-256 mismatch for ${fname}: expected ${expectedHash}, actual ${actualHash}`);
    }
  }

  for (const pinnedFile of pinned.keys()) {
    if (!diskFiles.includes(pinnedFile)) {
      errors.push(`Pinned file missing on disk: ${pinnedFile}`);
    }
  }

  return { ok: errors.length === 0, errors, verifiedFiles: diskFiles.length };
}

export function loadStage2Scenarios(
  acceptanceDir: string = STAGE2_ACCEPTANCE_DIR,
): readonly ParsedFeatureScenario[] {
  const files = fs
    .readdirSync(acceptanceDir)
    .filter((name) => name.endsWith(".feature"))
    .sort();

  const scenarios: ParsedFeatureScenario[] = [];
  const seenReqIds = new Map<string, string>();

  for (const fname of files) {
    const lines = fs.readFileSync(path.join(acceptanceDir, fname), "utf8").replace(/\r\n/g, "\n").split("\n");
    let pendingReqTags: { reqId: string; line: number }[] = [];
    let current: {
      reqId: string;
      file: string;
      line: number;
      title: string;
      steps: string[];
      isOutline: boolean;
      inExamples: boolean;
      examplesRows: number;
    } | null = null;
    let inDocstring = false;

    const flush = (): void => {
      if (current) {
        if (current.isOutline && current.examplesRows < 2) {
          throw new Error(`Scenario Outline in ${current.file}:${current.line} missing Examples table (>= 2 rows)`);
        }
        scenarios.push({
          reqId: current.reqId,
          file: current.file,
          line: current.line,
          title: current.title,
          steps: current.steps,
        });
        current = null;
      }
    };

    for (let i = 0; i < lines.length; i += 1) {
      const stripped = (lines[i] ?? "").trim();
      const lineNo = i + 1;
      if (stripped.startsWith('"""')) {
        inDocstring = !inDocstring;
        continue;
      }
      if (inDocstring || !stripped || stripped.startsWith("#")) {
        continue;
      }
      if (stripped.startsWith("Feature:")) {
        if (pendingReqTags.length > 0) {
          throw new Error(`Feature-level @REQ-PG-* tag not permitted in ${fname}:${lineNo}`);
        }
        continue;
      }
      if (stripped.startsWith("@")) {
        for (const token of stripped.split(/\s+/)) {
          if (!token.startsWith("@")) {
            throw new Error(`Malformed tag token '${token}' in ${fname}:${lineNo}`);
          }
          if (token.startsWith("@REQ-PG-")) {
            const reqId = token.slice(1);
            if (!REQ_TAG_RE.test(reqId)) {
              throw new Error(`Malformed @REQ-PG-* tag '${token}' in ${fname}:${lineNo}`);
            }
            pendingReqTags.push({ reqId, line: lineNo });
          }
        }
        continue;
      }
      if (stripped.startsWith("Scenario:") || stripped.startsWith("Scenario Outline:")) {
        flush();
        if (pendingReqTags.length === 0) {
          throw new Error(`Untagged scenario in ${fname}:${lineNo}`);
        }
        if (pendingReqTags.length > 1) {
          throw new Error(`Stacked @REQ-PG-* tags above scenario in ${fname}:${lineNo}`);
        }
        const tag = pendingReqTags[0]!;
        const prior = seenReqIds.get(tag.reqId);
        if (prior) {
          throw new Error(`Duplicate @${tag.reqId} in ${fname}:${tag.line} (already in ${prior})`);
        }
        seenReqIds.set(tag.reqId, `${fname}:${tag.line}`);
        const colonIdx = stripped.indexOf(":");
        current = {
          reqId: tag.reqId,
          file: fname,
          line: lineNo,
          title: stripped.slice(colonIdx + 1).trim(),
          steps: [],
          isOutline: stripped.startsWith("Scenario Outline:"),
          inExamples: false,
          examplesRows: 0,
        };
        pendingReqTags = [];
        continue;
      }
      if (current && (stripped.startsWith("Examples:") || stripped.startsWith("Scenarios:"))) {
        current.inExamples = true;
        current.examplesRows = 0;
        continue;
      }
      if (current && stripped.startsWith("|")) {
        if (current.inExamples) {
          current.examplesRows += 1;
        }
        continue;
      }
      if (current && /^(Given|When|Then|And|But)\s+/.test(stripped)) {
        if (current.inExamples) {
          throw new Error(`Step after Examples in ${fname}:${lineNo}`);
        }
        current.steps.push(stripped);
      }
    }
    flush();
    if (pendingReqTags.length > 0) {
      throw new Error(`Dangling @REQ-PG-* tag at EOF in ${fname}:${pendingReqTags[0]!.line}`);
    }
  }
  return scenarios;
}

export function loadDoneRequirements(
  doneReqsPath: string = path.join(ACCEPTANCE_META_DIR, "done-reqs.txt"),
): ReadonlySet<string> {
  if (!fs.existsSync(doneReqsPath)) {
    throw new Error(`Missing required finish-line file: ${doneReqsPath}`);
  }
  const done = new Set<string>();
  const lines = fs.readFileSync(doneReqsPath, "utf8").replace(/\r\n/g, "\n").split("\n");
  for (const raw of lines) {
    const cleaned = raw.trim();
    if (cleaned && !cleaned.startsWith("#")) {
      done.add(cleaned);
    }
  }
  return done;
}

export async function runAcceptanceSuite(
  scenarios: readonly ParsedFeatureScenario[],
  bindings: ReadonlyMap<string, ScenarioBinding>,
  doneReqs: ReadonlySet<string>,
): Promise<AcceptanceRunSummary> {
  const scenarioIds = new Set(scenarios.map((s) => s.reqId));
  const unboundReqs: string[] = [];
  const orphanBindings: string[] = [];
  const unknownDoneReqs = [...doneReqs].filter((id) => !scenarioIds.has(id)).sort();
  const doneFailed: { reqId: string; error: string }[] = [];
  const unexpectedRedErrors: { reqId: string; error: string }[] = [];
  const unexpectedXpass: string[] = [];
  const byArea: Record<string, { total: number; done: number; redPending: number }> = {};

  for (const boundReq of bindings.keys()) {
    if (!scenarioIds.has(boundReq)) {
      orphanBindings.push(boundReq);
    }
  }

  let donePassed = 0;
  let redPendingCount = 0;

  for (const scenario of scenarios) {
    const areaMatch = /^REQ-PG-([A-Z]+)-\d{3}$/.exec(scenario.reqId);
    const area = areaMatch?.[1] ?? "UNKNOWN";
    const bucket = byArea[area] ?? { total: 0, done: 0, redPending: 0 };
    bucket.total += 1;
    byArea[area] = bucket;

    const binding = bindings.get(scenario.reqId);
    if (!binding) {
      unboundReqs.push(scenario.reqId);
      continue;
    }

    const isDone = doneReqs.has(scenario.reqId);
    try {
      await binding(scenario);
      if (isDone) {
        donePassed += 1;
        bucket.done += 1;
      } else {
        unexpectedXpass.push(scenario.reqId);
      }
    } catch (err) {
      if (isDone) {
        doneFailed.push({
          reqId: scenario.reqId,
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        const isExpectedStubFailure = err instanceof NotImplementedSliceError && err.reqId === scenario.reqId;
        const isAssertionFailure = err instanceof Error && err.name === "AssertionError";
        if (!isExpectedStubFailure && !isAssertionFailure) {
          unexpectedRedErrors.push({
            reqId: scenario.reqId,
            error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
          });
        }
        redPendingCount += 1;
        bucket.redPending += 1;
      }
    }
  }

  return {
    total: scenarios.length,
    bound: scenarios.length - unboundReqs.length,
    doneCount: doneReqs.size,
    donePassed,
    doneFailed,
    unknownDoneReqs,
    redPendingCount,
    unexpectedRedErrors,
    unexpectedXpass,
    unboundReqs,
    orphanBindings,
    byArea,
  };
}

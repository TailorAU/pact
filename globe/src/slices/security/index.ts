import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NotImplementedSliceError } from "../../ports/errors.js";
import type { RouteHeaderMap, RouteSecurityTier, SecurityPolicyConfig } from "../../ports/security-policy.js";
import type { GateFaultPacket } from "../../gates/fault-packet.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const GLOBE_PACKAGE_ROOT =
  path.basename(path.resolve(THIS_DIR, "..", "..", "..")) === "dist"
    ? path.resolve(THIS_DIR, "..", "..", "..", "..")
    : path.resolve(THIS_DIR, "..", "..", "..");
const REPO_ROOT = path.resolve(GLOBE_PACKAGE_ROOT, "..");
const VALIDATOR_SCRIPT = path.join(REPO_ROOT, "docs", "globe", "stage2", "tools", "validate.py");
const DEFAULT_GLOBE_DOCS_ROOT = path.join(REPO_ROOT, "docs", "globe");

export interface HygieneGateOptions {
  readonly namesFile?: string | null;
  readonly extraScan?: readonly string[];
  readonly requireNamesFile?: boolean;
  /** Internal test hook for cheat-testing fail-closed stdout parsing. */
  readonly validatorScriptOverride?: string;
}

export function buildRouteSecurityHeaders(
  _tier: RouteSecurityTier,
  _config: SecurityPolicyConfig,
): RouteHeaderMap {
  throw new NotImplementedSliceError("REQ-PG-XSEC-001", "slices/security/route-csp");
}

function makeHygieneFault(file: string, expected: string, actual: string): GateFaultPacket {
  return {
    req_id: "REQ-PG-XSEC-002",
    file,
    line: 1,
    expected,
    actual,
  };
}

/**
 * Executes the automated public MIT hygiene & Stage 2/4 schema validator (REQ-PG-XSEC-002),
 * failing closed on missing/non-directory targets, flag-like paths, unparseable stdout,
 * missing {"status":"ok","faults":0} verdict, or any emitted fault packets.
 */
export async function runPublicMitHygieneGate(
  rootDir: string,
  options: HygieneGateOptions = {},
): Promise<{
  readonly passed: boolean;
  readonly faults: readonly GateFaultPacket[];
}> {
  const trimmedRoot = rootDir.trim();
  if (!trimmedRoot || trimmedRoot.startsWith("-")) {
    return {
      passed: false,
      faults: [makeHygieneFault(rootDir || "<empty>", "non-empty non-flag directory path", `invalid rootDir: '${rootDir}'`)],
    };
  }

  const isDefaultRepoScan = trimmedRoot === "." || trimmedRoot === "./" || trimmedRoot === ".\\";
  const resolvedRoot = isDefaultRepoScan ? DEFAULT_GLOBE_DOCS_ROOT : path.resolve(trimmedRoot);

  let rootStat: fs.Stats;
  try {
    rootStat = fs.statSync(resolvedRoot);
  } catch (err) {
    return {
      passed: false,
      faults: [
        makeHygieneFault(
          trimmedRoot,
          "existing PACT Globe root directory",
          err instanceof Error ? err.message : `missing directory: ${trimmedRoot}`,
        ),
      ],
    };
  }
  if (!rootStat.isDirectory()) {
    return {
      passed: false,
      faults: [makeHygieneFault(trimmedRoot, "directory path for PACT Globe root", `not a directory: ${trimmedRoot}`)],
    };
  }

  let resolvedNamesFile: string | undefined;
  if (typeof options.namesFile === "string") {
    const trimmedNames = options.namesFile.trim();
    if (!trimmedNames || trimmedNames.startsWith("-")) {
      return {
        passed: false,
        faults: [
          makeHygieneFault(
            options.namesFile || "<empty>",
            "non-empty non-flag PACT_NAMES_FILE path",
            `invalid namesFile: '${options.namesFile}'`,
          ),
        ],
      };
    }
    resolvedNamesFile = path.resolve(trimmedNames);
  }

  const rawExtraTargets =
    options.extraScan ??
    (isDefaultRepoScan
      ? [
          path.join(REPO_ROOT, "docs", "pact-stack-architecture.svg"),
          path.join(REPO_ROOT, "docs", "PACT_FAMILY.md"),
          GLOBE_PACKAGE_ROOT,
        ]
      : []);

  const resolvedExtraTargets: string[] = [];
  for (const rawTarget of rawExtraTargets) {
    const trimmed = rawTarget.trim();
    if (!trimmed || trimmed.startsWith("-")) {
      return {
        passed: false,
        faults: [
          makeHygieneFault(
            rawTarget || "<empty>",
            "non-empty non-flag --extra-scan path",
            `rejected flag-like or empty extraScan path: '${rawTarget}'`,
          ),
        ],
      };
    }
    const resolved = path.resolve(trimmed);
    if (resolved.startsWith("-")) {
      return {
        passed: false,
        faults: [makeHygieneFault(rawTarget, "safe resolved --extra-scan path", `resolved path starts with '-': ${resolved}`)],
      };
    }
    resolvedExtraTargets.push(resolved);
  }

  const scriptPath = options.validatorScriptOverride ? path.resolve(options.validatorScriptOverride) : VALIDATOR_SCRIPT;
  const args: string[] = ["-B", scriptPath, `--root=${resolvedRoot}`];
  if (resolvedNamesFile !== undefined) {
    args.push(`--names-file=${resolvedNamesFile}`);
  }
  if (resolvedExtraTargets.length > 0) {
    args.push("--extra-scan", ...resolvedExtraTargets);
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options.namesFile === null) {
    delete env["PACT_NAMES_FILE"];
  }
  if (options.requireNamesFile === true) {
    env["PACT_GATE"] = "1";
  } else if (options.requireNamesFile === false) {
    delete env["PACT_GATE"];
  }

  const pythonBin = process.platform === "win32" ? "python" : "python3";
  const result = spawnSync(pythonBin, args, { encoding: "utf8", env });

  if (result.error) {
    return {
      passed: false,
      faults: [makeHygieneFault("docs/globe/stage2/tools/validate.py", "python validator execution", result.error.message)],
    };
  }

  const faults: GateFaultPacket[] = [];
  let sawExplicitOkVerdict = false;
  let sawMalformedStdout = false;
  const stdoutLines = (result.stdout ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of stdoutLines) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed["status"] === "ok" && parsed["faults"] === 0) {
        sawExplicitOkVerdict = true;
      } else if (
        typeof parsed["req_id"] === "string" &&
        typeof parsed["file"] === "string" &&
        typeof parsed["line"] === "number" &&
        typeof parsed["expected"] === "string" &&
        typeof parsed["actual"] === "string"
      ) {
        faults.push({
          req_id: parsed["req_id"],
          file: parsed["file"],
          line: parsed["line"],
          expected: parsed["expected"],
          actual: parsed["actual"],
        });
      } else {
        sawMalformedStdout = true;
      }
    } catch {
      sawMalformedStdout = true;
    }
  }

  if (result.status === 0 && faults.length === 0 && sawExplicitOkVerdict && !sawMalformedStdout) {
    return { passed: true, faults: [] };
  }

  if (faults.length === 0) {
    faults.push(
      makeHygieneFault(
        "docs/globe/stage2/tools/validate.py",
        'exit code 0 with clean JSON {"status":"ok","faults":0} verdict',
        `exit=${String(result.status)} okVerdict=${String(sawExplicitOkVerdict)} malformedStdout=${String(sawMalformedStdout)} output=${(result.stderr || result.stdout || "empty").trim().slice(-300)}`,
      ),
    );
  }

  return { passed: false, faults };
}

export function validateExternalEntityUrl(_candidateUrl: string): boolean {
  throw new NotImplementedSliceError("REQ-PG-XSEC-003", "slices/security/url-validators");
}

export function validateLocalCameraUrl(_candidateUrl: string): boolean {
  throw new NotImplementedSliceError("REQ-PG-XSEC-003", "slices/security/url-validators");
}

export function validateRadarHostUrl(_candidateUrl: string, _allowedHosts: readonly string[]): boolean {
  throw new NotImplementedSliceError("REQ-PG-XSEC-003", "slices/security/url-validators");
}

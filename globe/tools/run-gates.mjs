#!/usr/bin/env node
/**
 * Unified Stage 4 & Stage 5 Gate Runner for PACT Globe (TailorAU/pact).
 * Executes:
 *   1. Public MIT Hygiene Gate (REQ-PG-XSEC-002 via docs/globe/stage2/tools/validate.py)
 *   2. Stage 4 Cheat-Tested Security, Privacy, PACT §25, Seam & Hygiene Gate Suites
 *   3. Stage 5 Implemented Vertical-Slice Unit Tests + Stage 3 Schema/Arch/Server/BDD Suites
 * Emits structured JSON verdict (or exact JSON fault packets on failure) and exits non-zero on any fault.
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPublicMitHygieneGate } from "../dist/src/slices/security/index.js";
import {
  loadDoneRequirements,
  loadStage2Scenarios,
  runAcceptanceSuite,
  verifyPinnedFeatureHashes,
} from "../dist/tests/acceptance/gherkin-runner.js";
import { STAGE2_SCENARIO_BINDINGS } from "../dist/tests/acceptance/bindings.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const GLOBE_ROOT = path.resolve(THIS_DIR, "..");

async function main() {
  const faults = [];

  // 1. Live Public MIT Hygiene Gate (honors PACT_GATE / PACT_NAMES_FILE env when set)
  const namesFile = process.env.PACT_NAMES_FILE || undefined;
  const hygiene = await runPublicMitHygieneGate(".", namesFile ? { namesFile } : {});
  if (!hygiene.passed) {
    faults.push(...hygiene.faults);
  }

  // 2. Execute all Stage 3 & Stage 4 test suites (including cheat-tests)
  const testFiles = [
    "dist/tests/gates/csp-gate.test.js",
    "dist/tests/gates/privacy-gate.test.js",
    "dist/tests/gates/pact25-gate.test.js",
    "dist/tests/gates/seam-gate.test.js",
    "dist/tests/gates/hygiene-gate.test.js",
    "dist/tests/slices/graph.test.js",
    "dist/tests/slices/map-and-security.test.js",
    "dist/tests/slices/feeds.test.js",
    "dist/tests/slices/pact.test.js",
    "dist/tests/slices/teleop.test.js",
    "dist/tests/slices/ux.test.js",
    "dist/tests/slices/solar.test.js",
    "dist/tests/slices/lean-proofs.test.js",
    "dist/tests/client/digital-twin.test.js",
    "dist/tests/schemas/schemas.test.js",
    "dist/tests/architecture/boundaries.test.js",
    "dist/tests/server/app.test.js",
    "dist/tests/server/live-feeds.test.js",
    "dist/tests/acceptance/acceptance.test.js",
  ];

  const suiteRun = spawnSync(process.execPath, ["--test", ...testFiles], {
    cwd: GLOBE_ROOT,
    encoding: "utf8",
  });
  if (suiteRun.error || suiteRun.status !== 0) {
    const rawOutput = (suiteRun.error?.message || suiteRun.stderr || suiteRun.stdout || `exit ${suiteRun.status}`).trim();
    faults.push({
      req_id: "STAGE4-GATES",
      file: "globe/tools/run-gates.mjs",
      line: 1,
      expected: "all Stage 3, Stage 4, and Stage 5 slice test and gate suites pass",
      actual: rawOutput.slice(-600),
    });
  }

  // 3. Verify pinned .feature SHA-256 hashes & exact BDD progress invariants
  const hashCheck = verifyPinnedFeatureHashes();
  if (!hashCheck.ok || hashCheck.verifiedFiles === 0) {
    const errors = hashCheck.errors.length > 0 ? hashCheck.errors : ["verifiedFeatureFiles === 0"];
    for (const err of errors) {
      faults.push({
        req_id: "BDD-HASH-PIN",
        file: "globe/tests/acceptance/feature-hashes.tsv",
        line: 1,
        expected: "pinned canonical LF SHA-256 match with >= 1 .feature file",
        actual: err,
      });
    }
  }

  const scenarios = loadStage2Scenarios();
  if (scenarios.length === 0) {
    faults.push({
      req_id: "BDD-SCENARIOS",
      file: "docs/globe/stage2/acceptance",
      line: 1,
      expected: ">= 1 Stage 2 BDD scenario loaded",
      actual: "0 scenarios loaded",
    });
  }

  const doneReqs = loadDoneRequirements();
  const summary = await runAcceptanceSuite(scenarios, STAGE2_SCENARIO_BINDINGS, doneReqs);

  if (
    summary.unboundReqs.length > 0 ||
    summary.orphanBindings.length > 0 ||
    summary.unknownDoneReqs.length > 0 ||
    summary.doneFailed.length > 0 ||
    summary.donePassed !== summary.doneCount ||
    summary.unexpectedXpass.length > 0 ||
    summary.unexpectedRedErrors.length > 0
  ) {
    faults.push({
      req_id: "BDD-FINISH-LINE",
      file: "globe/tests/acceptance/done-reqs.txt",
      line: 1,
      expected: "0 unbound, 0 orphans, 0 unknown/failed done-reqs, donePassed === doneCount, 0 unexpected XPASS/errors",
      actual: JSON.stringify({
        unboundReqs: summary.unboundReqs,
        orphanBindings: summary.orphanBindings,
        unknownDoneReqs: summary.unknownDoneReqs,
        doneCount: summary.doneCount,
        donePassed: summary.donePassed,
        doneFailed: summary.doneFailed,
        unexpectedXpass: summary.unexpectedXpass,
        unexpectedRedErrors: summary.unexpectedRedErrors,
      }),
    });
  }

  if (faults.length > 0) {
    for (const fault of faults) {
      console.log(JSON.stringify(fault));
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    JSON.stringify({
      status: "ok",
      stage: 5,
      verifiedFeatureFiles: hashCheck.verifiedFiles,
      totalRequirements: summary.total,
      doneRequirements: summary.donePassed,
      redPendingRequirements: summary.redPendingCount,
      faults: 0,
    }),
  );
}

main().catch((err) => {
  console.log(
    JSON.stringify({
      req_id: "STAGE4-GATES",
      file: "globe/tools/run-gates.mjs",
      line: 1,
      expected: "structured Stage 4 gate execution without uncaught exception",
      actual: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exitCode = 1;
});

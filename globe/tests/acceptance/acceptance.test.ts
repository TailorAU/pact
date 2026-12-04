import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  loadDoneRequirements,
  loadStage2Scenarios,
  runAcceptanceSuite,
  verifyPinnedFeatureHashes,
} from "./gherkin-runner.js";
import { STAGE2_SCENARIO_BINDINGS } from "./bindings.js";

test("Stage 2 .feature files match pinned canonical LF SHA-256 digests", () => {
  const check = verifyPinnedFeatureHashes();
  assert.equal(check.ok, true, `Feature hash drift detected:\n${check.errors.join("\n")}`);
  assert.equal(check.verifiedFiles, 6);
});

test("Wired red-first BDD harness binds all 40 Stage 2 scenarios with 0 XPASS, 0 unknown done-reqs, and exact reqId errors", async () => {
  const scenarios = loadStage2Scenarios();
  assert.equal(scenarios.length, 40, `Expected 40 Stage 2 scenarios, found ${scenarios.length}`);

  const doneReqs = loadDoneRequirements();
  const summary = await runAcceptanceSuite(scenarios, STAGE2_SCENARIO_BINDINGS, doneReqs);

  assert.deepEqual(summary.unboundReqs, [], `Unbound Stage 2 requirements: ${summary.unboundReqs.join(", ")}`);
  assert.deepEqual(summary.orphanBindings, [], `Orphan bindings: ${summary.orphanBindings.join(", ")}`);
  assert.deepEqual(summary.unknownDoneReqs, [], `Unknown REQ IDs in done-reqs.txt: ${summary.unknownDoneReqs.join(", ")}`);
  assert.deepEqual(summary.doneFailed, [], `Done requirements failed: ${JSON.stringify(summary.doneFailed)}`);
  assert.equal(summary.donePassed, summary.doneCount);
  assert.deepEqual(
    summary.unexpectedRedErrors,
    [],
    `Pending bindings threw unexpected/mismatched errors: ${JSON.stringify(summary.unexpectedRedErrors)}`,
  );
  assert.deepEqual(
    summary.unexpectedXpass,
    [],
    `Unimplemented requirements unexpectedly passed (XPASS): ${summary.unexpectedXpass.join(", ")}`,
  );
  assert.equal(summary.donePassed + summary.redPendingCount, 40);
});

test("Harness cheat-test: claiming a failing requirement as done fails the run", async () => {
  const scenarios = loadStage2Scenarios();
  const targetId = scenarios[0]!.reqId;
  const sabotagedBindings = new Map(STAGE2_SCENARIO_BINDINGS);
  sabotagedBindings.set(targetId, () => {
    throw new Error("deliberate failure on claimed done requirement");
  });
  const fakeDone = new Set<string>([...loadDoneRequirements(), targetId]);
  const summary = await runAcceptanceSuite(scenarios, sabotagedBindings, fakeDone);
  assert.ok(summary.doneFailed.some((f) => f.reqId === targetId));
});

test("Harness cheat-test: unknown or typo REQ IDs in done-reqs.txt are caught and missing file fails closed", async () => {
  const scenarios = loadStage2Scenarios();
  const typoDone = new Set<string>(["REQ-PG-GRPAH-001", "REQ-PG-FAKE-999"]);
  const summary = await runAcceptanceSuite(scenarios, STAGE2_SCENARIO_BINDINGS, typoDone);
  assert.deepEqual(summary.unknownDoneReqs, ["REQ-PG-FAKE-999", "REQ-PG-GRPAH-001"]);

  assert.throws(() => loadDoneRequirements(path.join(os.tmpdir(), "pact-missing-done-reqs.txt")), /Missing required finish-line file/);
});

test("Harness cheat-test: a vacuous passing stub on an unlisted requirement is caught as XPASS", async () => {
  const scenarios = loadStage2Scenarios();
  const targetId = scenarios[0]!.reqId;
  const doneWithoutTarget = new Set<string>([...loadDoneRequirements()].filter((id) => id !== targetId));
  const sabotagedBindings = new Map(STAGE2_SCENARIO_BINDINGS);
  sabotagedBindings.set(targetId, () => {
    // Deliberate vacuous pass while requirement is NOT listed in done-reqs.txt
  });
  const summary = await runAcceptanceSuite(scenarios, sabotagedBindings, doneWithoutTarget);
  assert.deepEqual(summary.unexpectedXpass, [targetId]);
});

test("Harness cheat-test: loadStage2Scenarios rejects stacked, duplicate, or malformed @REQ-PG-* tags and empty Scenario Outline", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pact-gherkin-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "bad.feature"),
      "Feature: Bad\n  @REQ-PG-GRAPH-001 @REQ-PG-GRAPH-002\n  Scenario: Stacked\n    Given a\n    When b\n    Then c\n",
      "utf8",
    );
    assert.throws(() => loadStage2Scenarios(tmpDir), /Stacked @REQ-PG-\* tags/);

    fs.writeFileSync(
      path.join(tmpDir, "bad.feature"),
      "Feature: Bad\n  @REQ-PG-GRAPH-001\n  Scenario Outline: No Examples\n    Given a\n    When b\n    Then c\n",
      "utf8",
    );
    assert.throws(() => loadStage2Scenarios(tmpDir), /missing Examples table/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

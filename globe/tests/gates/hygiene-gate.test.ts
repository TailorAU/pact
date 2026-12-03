import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runPublicMitHygieneGate } from "../../src/slices/security/index.js";
import { REPO_ROOT } from "../acceptance/gherkin-runner.js";

test("Stage 4 Hygiene gate (REQ-PG-XSEC-002): live repository corpus passes with 0 faults", async () => {
  const res = await runPublicMitHygieneGate(".", { requireNamesFile: false });
  assert.equal(res.passed, true, `Unexpected hygiene faults: ${JSON.stringify(res.faults)}`);
  assert.deepEqual(res.faults, []);
});

test("Stage 4 Hygiene cheat-tests: catches secrets, GUIDs, deny-names, PACT_GATE=1, flag injection, non-directory, empty root, and malformed stdout", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pact-hygiene-gate-"));
  try {
    const corpusCopy = path.join(tmpDir, "globe-docs");
    fs.cpSync(path.join(REPO_ROOT, "docs", "globe"), corpusCopy, { recursive: true });

    // Sabotage 1: secret token + JSON subscriptionId GUID + deny-listed customer name
    const invPath = path.join(corpusCopy, "stage1", "INVENTORY.md");
    const fakeSecret = "tailor_" + "sk_" + "Stage4CheatSecret9876";
    const fakeSubJson = '{"subscription' + 'Id": "11111111-2222-3333-' + '4444-555555555555"}';
    const syntheticCorp = "Synthetic" + "Stage4Client";
    fs.appendFileSync(invPath, `\n${fakeSecret}\n${fakeSubJson}\n${syntheticCorp}\n`, "utf8");

    const denyFile = path.join(tmpDir, "deny.txt");
    fs.writeFileSync(denyFile, `${syntheticCorp}\n`, "utf8");

    const sabotaged = await runPublicMitHygieneGate(corpusCopy, { namesFile: denyFile, extraScan: [] });
    assert.equal(sabotaged.passed, false);
    assert.ok(sabotaged.faults.some((f) => f.req_id === "REQ-PG-XSEC-002" && f.expected.includes("tailor_api_key")));
    assert.ok(sabotaged.faults.some((f) => f.req_id === "REQ-PG-XSEC-002" && f.expected.includes("cloud_subscription_guid")));
    assert.ok(sabotaged.faults.some((f) => f.req_id === "REQ-PG-XSEC-002" && f.expected.includes("deny-listed")));

    // Sabotage 2: argparse flag injection (--help via extraScan) MUST fail closed
    const flagInject = await runPublicMitHygieneGate(corpusCopy, { extraScan: ["--help"], requireNamesFile: false });
    assert.equal(flagInject.passed, false);
    assert.ok(flagInject.faults.some((f) => f.req_id === "REQ-PG-XSEC-002" && f.actual.includes("flag-like")));

    // Sabotage 3: malformed / non-JSON stdout with exit 0 MUST fail closed (never fail open!)
    const fakeValidator = path.join(tmpDir, "fake_validator.py");
    fs.writeFileSync(fakeValidator, 'print("usage: validate.py [-h]")\n', "utf8");
    const malformedStdout = await runPublicMitHygieneGate(corpusCopy, {
      extraScan: [],
      requireNamesFile: false,
      validatorScriptOverride: fakeValidator,
    });
    assert.equal(malformedStdout.passed, false);
    assert.ok(malformedStdout.faults.some((f) => f.req_id === "REQ-PG-XSEC-002" && f.actual.includes("okVerdict=false")));

    // Sabotage 4: fail closed when PACT_GATE=1 without PACT_NAMES_FILE
    const gateNoNames = await runPublicMitHygieneGate(path.join(REPO_ROOT, "docs", "globe"), {
      namesFile: null,
      extraScan: [],
      requireNamesFile: true,
    });
    assert.equal(gateNoNames.passed, false);
    assert.ok(gateNoNames.faults.some((f) => f.req_id === "REQ-PG-XSEC-002" && f.expected.includes("PACT_GATE=1")));

    // Sabotage 5: empty rootDir, non-directory file, and missing target directory all fail closed
    const emptyRoot = await runPublicMitHygieneGate("   ");
    assert.equal(emptyRoot.passed, false);
    assert.equal(emptyRoot.faults[0]?.req_id, "REQ-PG-XSEC-002");

    const fileAsRoot = await runPublicMitHygieneGate(denyFile);
    assert.equal(fileAsRoot.passed, false);
    assert.ok(fileAsRoot.faults[0]?.actual.includes("not a directory"));

    const missingDir = await runPublicMitHygieneGate(path.join(tmpDir, "does-not-exist"));
    assert.equal(missingDir.passed, false);
    assert.equal(missingDir.faults[0]?.req_id, "REQ-PG-XSEC-002");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

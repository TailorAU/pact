import {
  loadDoneRequirements,
  loadStage2Scenarios,
  runAcceptanceSuite,
  verifyPinnedFeatureHashes,
} from "./gherkin-runner.js";
import { STAGE2_SCENARIO_BINDINGS } from "./bindings.js";

async function main(): Promise<void> {
  const hashCheck = verifyPinnedFeatureHashes();
  const scenarios = loadStage2Scenarios();
  const doneReqs = loadDoneRequirements();
  const summary = await runAcceptanceSuite(scenarios, STAGE2_SCENARIO_BINDINGS, doneReqs);

  console.log(
    JSON.stringify(
      {
        stage: 5,
        featureHashesValid: hashCheck.ok,
        verifiedFeatureFiles: hashCheck.verifiedFiles,
        ...summary,
      },
      null,
      2,
    ),
  );

  if (
    !hashCheck.ok ||
    hashCheck.verifiedFiles === 0 ||
    scenarios.length === 0 ||
    summary.unboundReqs.length > 0 ||
    summary.orphanBindings.length > 0 ||
    summary.unknownDoneReqs.length > 0 ||
    summary.doneFailed.length > 0 ||
    summary.donePassed !== summary.doneCount ||
    summary.unexpectedRedErrors.length > 0 ||
    summary.unexpectedXpass.length > 0
  ) {
    process.exitCode = 1;
  }
}

void main();

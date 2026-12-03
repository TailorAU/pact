# PACT Globe — Stage 2 Specification & Failing BDD Acceptance Suite

> **Bottom line:** This directory holds the machine-validated Stage 2 requirements (`spec/requirements/*.yaml`, 40 atomic `REQ-PG-*` records), failing Gherkin acceptance scenarios (`acceptance/*.feature`), and cheat-tested validator (`tools/validate.py`) for the clean-room PACT Globe rebuild inside public MIT `TailorAU/pact` ([#96](https://github.com/TailorAU/pact/issues/96)).

- **Format & House Rules:** [`STAGE2-FORMAT.md`](STAGE2-FORMAT.md).
- **Standalone Brief:** [`../FIRST-PRINCIPLES-BRIEF.md`](../FIRST-PRINCIPLES-BRIEF.md).
- **Stage 1 Inventory:** [`../stage1/INVENTORY.md`](../stage1/INVENTORY.md) and [`../stage1/CAPABILITY-MATRIX.yaml`](../stage1/CAPABILITY-MATRIX.yaml).
- **Status:** All requirement records start at `status: draft` until signed off and verified by an independent External Breaker through Stages 3–6.

## Running the Stage 2 Gate Locally

```bash
python3 docs/globe/stage2/tools/validate.py --extra-scan docs/pact-stack-architecture.svg docs/PACT_FAMILY.md
python3 -m unittest docs/globe/stage2/tools/test_validate.py -v
```

`validate.py` exits `0` when all schemas, banned-word guards, 100% Stage 1 capability and `DEF-PG-*` defect coverage, 1:1 `.feature` tag mappings, and public MIT hygiene checks pass, or exits `1` emitting machine-readable JSON fault packets (`{req_id, file, line, expected, actual}`). Set `PACT_GATE=1` with `PACT_NAMES_FILE=/path/to/denylist.txt` to enforce fail-closed external name-list scanning.

# Stage 2: Specify — Normative Format & Validation Rules (PACT Globe)

> **Bottom line:** Every PACT Globe requirement in `spec/requirements/*.yaml` must be atomic, source-traced, free of banned vague words and private/customer/cloud identifiers, and paired 1:1 with at least one `Given / When / Then` acceptance scenario in `acceptance/*.feature`, verified automatically by `tools/validate.py`.

## House Rules

1. **First sentence = bottom line.** Plain words, no filler.
2. **Prescriptive or measurable performance only:** Every requirement has `kind: prescriptive` (an exact verifiable control) or `kind: performance` (an outcome with a non-null `measure` stating the number, unit, and measurement method).
3. **Banned vague words in `statement`:** `fast`, `secure`, `appropriate`, `robust`, `user-friendly`, `as needed`, `where possible`, `seamless`, `graceful`, `proper`, `cleanly`, `properly`, `reasonable`, `efficient`, `modern`, `scalable`, `etc.` — rejected automatically by `tools/validate.py`.
4. **One requirement says one thing:** Split compound controls into separate `REQ-PG-*` records.
5. **100% source traceability:** Every record lists at least one valid `source` (`CAP-PG-NNN`, `DEF-PG-NN`, `PACT-v2.3`, or `PG-*` brief clause).
6. **100% Stage 1 coverage:** `spec/requirements/PG-COVERAGE.yaml` must cover every `CAP-PG-*` entry in `../stage1/CAPABILITY-MATRIX.yaml`. Every `keep` or `change` capability must map to `>= 1` `REQ-PG-*` ID; every `drop` or `later` capability must have `requirements: []` and a non-empty `reason_if_none`.
7. **1:1 Gherkin `.feature` parity:** Every `REQ-PG-*` ID across all YAML files must appear as `@REQ-PG-*` in `acceptance/*.feature`, with `Given`, `When`, and `Then` steps.
8. **Public MIT hygiene (hard fail):** Zero real customer/organisation names, zero cloud provider account/subscription IDs or names in requirement statements, zero secret tokens, and zero private personal coordinates anywhere under `docs/globe/`.
9. **Machine-readable fault packets:** Any validation error emits JSON lines with `{ "req_id", "file", "line", "expected", "actual" }`.

## Requirement YAML Schema

Every YAML file under `spec/requirements/PG-*.yaml` (except `PG-COVERAGE.yaml`) is a YAML list where every record has these exact keys:

```yaml
- id: REQ-PG-GRAPH-001
  title: Route standards with real issuing bodies to verified headquarters
  kind: prescriptive          # prescriptive | performance
  statement: >-
    Every standard or norm citing an allow-listed issuing body resolves to that body's verified headquarters coordinates using word-boundary matching.
  measure: null               # required non-null string when kind == performance
  source: [CAP-PG-002, DEF-PG-09, PG-MODEL-04]
  acceptance:
    - given: a public standard citing BIPM SI Brochure
      when: the epistemic graph resolves its geographic anchor
      then: it routes to Sevres headquarters coordinates and not to any substring-matched region
  slice: slices/graph/authority-hq
  depends_on: []
  open_question: null
  evidence: null
  status: draft
```

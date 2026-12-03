#!/usr/bin/env python3
"""
Cheat-test suite for docs/globe/stage2/tools/validate.py.
Proves both that the real Stage 2 corpus passes with zero faults AND that every gate catches
deliberate sabotage with structured JSON fault packets {req_id, file, line, expected, actual}.
"""

from __future__ import annotations

import shutil
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from validate import validate_globe_stage2  # noqa: E402

GLOBE_ROOT = Path(__file__).resolve().parents[2]
REPO_ROOT = Path(__file__).resolve().parents[4]


class TestStage2ValidatorCheatTests(unittest.TestCase):
    def _copy_corpus(self, tmpdir: str) -> Path:
        dest = Path(tmpdir) / "globe"
        shutil.copytree(GLOBE_ROOT, dest)
        return dest

    def test_real_stage2_corpus_and_extra_docs_pass_with_zero_faults(self) -> None:
        extra = [
            REPO_ROOT / "docs" / "pact-stack-architecture.svg",
            REPO_ROOT / "docs" / "PACT_FAMILY.md",
        ]
        faults = validate_globe_stage2(GLOBE_ROOT, extra_scan=extra, require_names_file=False)
        self.assertEqual(faults, [], f"Unexpected Stage 2 faults: {faults}")

    def test_catches_banned_vague_word_multiline_and_inflected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            target = root / "stage2" / "spec" / "requirements" / "PG-UX.yaml"
            target.write_text(
                target.read_text(encoding="utf-8").replace(
                    "Across 1440x900", "Gracefully and as\n    needed across 1440x900"
                ),
                encoding="utf-8",
            )
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any("graceful" in f["expected"] for f in faults), faults)
            self.assertTrue(any("as needed" in f["expected"] for f in faults), faults)
            for f in faults:
                self.assertEqual(set(f.keys()), {"req_id", "file", "line", "expected", "actual"})

    def test_catches_cloud_provider_name_in_statement(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            target = root / "stage2" / "spec" / "requirements" / "PG-PACT.yaml"
            target.write_text(
                target.read_text(encoding="utf-8").replace(
                    "versioned read-only HTTP", "Google\n    Cloud hosted versioned read-only HTTP"
                ),
                encoding="utf-8",
            )
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any("cloud-neutral" in f["expected"] for f in faults), faults)

    def test_catches_performance_requirement_missing_measure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            target = root / "stage2" / "spec" / "requirements" / "PG-FEEDS.yaml"
            text = target.read_text(encoding="utf-8")
            target.write_text(
                text.replace(
                    "measure: Live aviation endpoint responds within <= 2000 ms p95 on cache miss and <= 150 ms p95 on cache hit across 20 consecutive probes.",
                    "measure: null",
                ),
                encoding="utf-8",
            )
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any("non-empty performance measure" in f["expected"] for f in faults), faults)

    def test_catches_transitive_depends_on_cycle(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            target = root / "stage2" / "spec" / "requirements" / "PG-PACT.yaml"
            text = target.read_text(encoding="utf-8")
            # PACT-003 -> PACT-002 -> PACT-001; inject PACT-001 -> PACT-003 cycle
            mutated = text.replace(
                "depends_on: [REQ-PG-GRAPH-001]",
                "depends_on: [REQ-PG-GRAPH-001, REQ-PG-PACT-003]",
                1,
            )
            self.assertNotEqual(text, mutated)
            target.write_text(mutated, encoding="utf-8")
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any("acyclic depends_on graph" in f["expected"] for f in faults), faults)

    def test_catches_verified_requirement_without_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            target = root / "stage2" / "spec" / "requirements" / "PG-PACT.yaml"
            target.write_text(
                target.read_text(encoding="utf-8").replace("status: draft", "status: verified", 1),
                encoding="utf-8",
            )
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any("non-empty evidence for status=verified" in f["expected"] for f in faults), faults)

    def test_catches_unmapped_stage1_capability_in_coverage(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            cov = root / "stage2" / "spec" / "requirements" / "PG-COVERAGE.yaml"
            text = cov.read_text(encoding="utf-8")
            target_block = (
                "- cap: CAP-PG-001\n"
                "  name: 4D epistemic coordinate projection (X, Y, Z, T)\n"
                "  decision: keep\n"
                "  requirements: [REQ-PG-GRAPH-001]\n"
                "  reason_if_none: null\n"
            )
            self.assertIn(target_block, text)
            cov.write_text(text.replace(target_block, ""), encoding="utf-8")
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any(f["req_id"] == "CAP-PG-001" for f in faults), faults)

    def test_catches_missing_bdd_feature_tag(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            feat = root / "stage2" / "acceptance" / "04-pact-seams-and-protocol.feature"
            feat.write_text(
                feat.read_text(encoding="utf-8").replace("@REQ-PG-PACT-003\n", ""),
                encoding="utf-8",
            )
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any(f["req_id"] == "REQ-PG-PACT-003" for f in faults), faults)

    def test_catches_duplicate_bdd_tag_and_out_of_order_steps(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            feat = root / "stage2" / "acceptance" / "04-pact-seams-and-protocol.feature"
            original = feat.read_text(encoding="utf-8")
            # Duplicate @REQ-PG-PACT-001 with out-of-order Then before Given
            bad_scenario = (
                "\n  @REQ-PG-PACT-001\n"
                "  Scenario: Out of order duplicate scenario\n"
                "    Then outcome happens first\n"
                "    When action happens second\n"
                "    Given precondition happens last\n"
            )
            feat.write_text(original + bad_scenario, encoding="utf-8")
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any("unique @REQ-PG-* tag" in f["expected"] for f in faults), faults)
            self.assertTrue(any("Then after When" in f["expected"] for f in faults), faults)

    def test_catches_scenario_outline_missing_or_empty_examples_and_orphan_steps(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            feat = root / "stage2" / "acceptance" / "04-pact-seams-and-protocol.feature"
            mutated = feat.read_text(encoding="utf-8").replace(
                "Scenario: Validate embedded PACT v2.3 envelopes",
                "Scenario Outline: Validate embedded PACT v2.3 envelopes",
            )
            mutated += "\n    Examples:\n"
            mutated = mutated.replace(
                "Feature: PACT v2.3 Protocol Alignment and Strict Fabric-to-Fabric Seam Verification\n",
                "Feature: PACT v2.3 Protocol Alignment and Strict Fabric-to-Fabric Seam Verification\n  Given orphan step outside scenario\n",
            )
            feat.write_text(mutated, encoding="utf-8")
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any("Examples header and >= 1 data row" in f["expected"] for f in faults), faults)
            self.assertTrue(any("step inside Scenario before Examples" in f["expected"] for f in faults), faults)

    def test_catches_secret_token_and_cloud_subscription_or_tenant_json_guids(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            leak = root / "stage1" / "INVENTORY.md"
            fake_secret = "tailor_" + "sk_" + "FakeLeakedToken123456"
            fake_uuid = "11111111-2222-3333-" + "4444-555555555555"
            fake_sub_url = "/subscriptions/" + fake_uuid
            fake_sub_json = '{"subscription' + 'Id": "' + fake_uuid + '"}'
            fake_tenant_json = '{"tenant' + 'Id": "' + fake_uuid + '"}'
            leak.write_text(
                leak.read_text(encoding="utf-8")
                + f"\n{fake_secret}\n{fake_sub_url}\n{fake_sub_json}\n{fake_tenant_json}\n",
                encoding="utf-8",
            )
            faults = validate_globe_stage2(root, require_names_file=False)
            self.assertTrue(any("tailor_api_key" in f["expected"] for f in faults), faults)
            sub_faults = [f for f in faults if "cloud_subscription_guid" in f["expected"]]
            tenant_faults = [f for f in faults if "cloud_tenant_guid" in f["expected"]]
            self.assertEqual(len(sub_faults), 2, faults)
            self.assertEqual(len(tenant_faults), 1, faults)

    def test_catches_external_denylisted_name_including_punctuation_snake_camel_and_acronym_pascal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            corp = "Synthetic" + "SecretCorp"
            holdings = "Fake" + "Holdings Pty."
            acro = "ZQX"
            names = Path(tmp) / "deny.txt"
            names.write_text(f"{corp}\n{holdings}\n{acro}\n", encoding="utf-8")
            brief = root / "FIRST-PRINCIPLES-BRIEF.md"
            brief.write_text(
                brief.read_text(encoding="utf-8")
                + f"\nmy_{corp.lower()}_cell\nOwned by {holdings} today\nuse{corp}Client\n{acro}Cell\nmy{acro}Cell\n",
                encoding="utf-8",
            )
            faults = validate_globe_stage2(root, names_file=names)
            deny_faults = [
                f
                for f in faults
                if f["req_id"] == "REQ-PG-XSEC-002"
                and f["file"] == "FIRST-PRINCIPLES-BRIEF.md"
                and "deny-listed" in f["expected"]
            ]
            self.assertEqual(len(deny_faults), 5, faults)

    def test_uncited_inventory_defect_reports_exact_markdown_table_line(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            inv = root / "stage1" / "INVENTORY.md"
            inv.write_text(
                inv.read_text(encoding="utf-8") + "\n| **DEF-PG-99** | Synthetic uncited defect | Test | Test |\n",
                encoding="utf-8",
            )
            faults = validate_globe_stage2(root, require_names_file=False)
            def_faults = [f for f in faults if f["req_id"] == "DEF-PG-99"]
            self.assertEqual(len(def_faults), 1, faults)
            self.assertGreater(def_faults[0]["line"], 50, def_faults)

    def test_fails_closed_on_missing_or_empty_names_file_and_pact_gate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            missing = Path(tmp) / "does-not-exist.txt"
            faults_missing = validate_globe_stage2(root, names_file=missing)
            self.assertTrue(any("existing non-empty PACT_NAMES_FILE" in f["expected"] for f in faults_missing))

            empty = Path(tmp) / "empty.txt"
            empty.write_text("# comment only\n\n", encoding="utf-8")
            faults_empty = validate_globe_stage2(root, names_file=empty)
            self.assertTrue(any(">= 1 active deny-list entry" in f["expected"] for f in faults_empty))

            faults_gate = validate_globe_stage2(root, names_file=None, require_names_file=True)
            self.assertTrue(any("PACT_NAMES_FILE supplied when PACT_GATE=1" in f["expected"] for f in faults_gate))

    def test_extra_scan_catches_secret_outside_docs_globe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self._copy_corpus(tmp)
            extra_svg = Path(tmp) / "diagram.svg"
            fake_key = "sk-" + "proj-" + "AbCdEfGhIjKlMnOpQrStUvWxYz"
            extra_svg.write_text(f"<svg>{fake_key}</svg>\n", encoding="utf-8")
            faults = validate_globe_stage2(root, extra_scan=[extra_svg], require_names_file=False)
            self.assertTrue(any("api_secret_key" in f["expected"] for f in faults), faults)


if __name__ == "__main__":
    unittest.main()

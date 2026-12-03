#!/usr/bin/env python3
"""
Stage 2 Validator & Public MIT Hygiene Gate for PACT Globe (TailorAU/pact).

Checks:
  1. YAML requirement schema, unique REQ-PG-* IDs, prescriptive vs performance measure rules,
     non-empty title/slice, verified/closed evidence gate, real CAP-PG-*/DEF-PG-* sources,
     and acyclic depends_on graph (3-color DFS).
  2. Banned vague words (including inflections and multi-line whitespace) & cloud provider names
     in requirement statements.
  3. 100% 1:1 coverage between Stage 1 CAPABILITY-MATRIX.yaml and Stage 2 PG-COVERAGE.yaml,
     plus 100% DEF-PG-01..12 blacklist coverage.
  4. Strict Gherkin .feature parsing (Feature header, unique 1:1 @REQ-PG-* tags, no stacked or
     dangling tags, monotonic Given -> When -> Then order, Examples on Scenario Outline) +
     feature-manifest.tsv header and row parity.
  5. Public MIT hygiene across docs/globe and any --extra-scan paths: zero secret tokens,
     cloud subscription/tenant GUIDs, or JWTs, plus fail-closed external PACT_NAMES_FILE
     deny-list scanning (required when PACT_GATE=1 or explicitly supplied).

On failure, emits one JSON fault packet per line:
  {"req_id": "...", "file": "...", "line": 1, "expected": "...", "actual": "..."}
and exits with status 1.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

import yaml

REQUIRED_REQ_KEYS = {
    "id",
    "title",
    "kind",
    "statement",
    "measure",
    "source",
    "acceptance",
    "slice",
    "depends_on",
    "open_question",
    "evidence",
    "status",
}

REQ_ID_RE = re.compile(r"^REQ-PG-[A-Z]+-\d{3}$")
CAP_ID_RE = re.compile(r"^CAP-PG-\d{3}$")
DEF_ID_RE = re.compile(r"^DEF-PG-\d{2}$")
VALID_SOURCE_RE = re.compile(r"^(CAP-PG-\d{3}|DEF-PG-\d{2}|PACT-v2\.3|PG-[A-Z0-9-]+)$")
INVENTORY_DEF_RE = re.compile(r"\|\s*\*\*(DEF-PG-\d{2})\*\*\s*\|")

BANNED_VAGUE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("fast", re.compile(r"\bfast(?:er|est)?\b", re.IGNORECASE)),
    ("secure", re.compile(r"\bsecure(?:ly|d)?\b", re.IGNORECASE)),
    ("appropriate", re.compile(r"\bappropriate(?:ly)?\b", re.IGNORECASE)),
    ("robust", re.compile(r"\brobust(?:ly|ness)?\b", re.IGNORECASE)),
    ("user-friendly", re.compile(r"\buser[-\s]+friendly\b", re.IGNORECASE)),
    ("as needed", re.compile(r"\bas\s+needed\b", re.IGNORECASE)),
    ("where possible", re.compile(r"\bwhere\s+possible\b", re.IGNORECASE)),
    ("seamless", re.compile(r"\bseamless(?:ly)?\b", re.IGNORECASE)),
    ("graceful", re.compile(r"\bgraceful(?:ly)?\b", re.IGNORECASE)),
    ("proper", re.compile(r"\bproper(?:ly)?\b", re.IGNORECASE)),
    ("cleanly", re.compile(r"\bcleanly\b", re.IGNORECASE)),
    ("reasonable", re.compile(r"\breasonabl[ey]\b", re.IGNORECASE)),
    ("efficient", re.compile(r"\befficient(?:ly)?\b", re.IGNORECASE)),
    ("modern", re.compile(r"\bmodern\b", re.IGNORECASE)),
    ("scalable", re.compile(r"\bscalable\b", re.IGNORECASE)),
    ("etc", re.compile(r"\betc\.?(?=\s|$|[,;)\]])", re.IGNORECASE)),
]

BANNED_CLOUD_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("azure", re.compile(r"\bazure\b", re.IGNORECASE)),
    ("aws", re.compile(r"\baws\b", re.IGNORECASE)),
    ("amazon web services", re.compile(r"\bamazon\s+web\s+services\b", re.IGNORECASE)),
    ("gcp", re.compile(r"\bgcp\b", re.IGNORECASE)),
    ("google cloud", re.compile(r"\bgoogle\s+cloud\b", re.IGNORECASE)),
]

_UUID_HEX = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"

SECRET_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("tailor_api_key", re.compile(r"\btailor_" + r"sk_[A-Za-z0-9_-]{8,}\b")),
    (
        "github_pat",
        re.compile(
            r"\b("
            + r"ghp_[A-Za-z0-9]{20,}|"
            + r"gho_[A-Za-z0-9]{20,}|"
            + r"github_pat_[A-Za-z0-9_]{20,})\b"
        ),
    ),
    (
        "api_secret_key",
        re.compile(r"\b" + r"sk-(?:(?:proj|ant)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{20,})\b"),
    ),
    ("aws_access_key", re.compile(r"\b" + r"AKIA[0-9A-Z]{16}\b")),
    ("private_key_block", re.compile("-----BEGIN " + r"(?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
    (
        "storage_conn_str",
        re.compile("DefaultEndpointsProtocol=https;" + r"[^\s]*" + "AccountKey=", re.IGNORECASE),
    ),
    (
        "cloud_subscription_guid",
        re.compile(
            r"(?:/subscriptions/"
            + _UUID_HEX
            + r"\b|\bsubscription[_-]?id['\"]?\s*[:=]\s*['\"`]?"
            + _UUID_HEX
            + r"\b)",
            re.IGNORECASE,
        ),
    ),
    (
        "cloud_tenant_guid",
        re.compile(r"\btenant[_-]?id['\"]?\s*[:=]\s*['\"`]?" + _UUID_HEX + r"\b", re.IGNORECASE),
    ),
    (
        "jwt_token",
        re.compile(r"\b" + r"eyJ[A-Za-z0-9_-]{10,}\." + r"eyJ[A-Za-z0-9_-]{10,}\." + r"[A-Za-z0-9_-]{10,}\b"),
    ),
]

SCANNED_EXTENSIONS = {
    ".md",
    ".yaml",
    ".yml",
    ".feature",
    ".tsv",
    ".py",
    ".json",
    ".svg",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".txt",
    ".sh",
    ".ps1",
    ".toml",
    ".html",
    ".css",
    ".sql",
}

SKIP_DIR_NAMES = {"__pycache__", ".git", "node_modules", "dist", ".venv", "venv"}
LOCKFILE_INTEGRITY_RE = re.compile(r'^\s*"integrity":\s*"sha(?:256|384|512)-[A-Za-z0-9+/=]+",?\s*$')


def make_fault(req_id: str, file_path: Path, root: Path, line: int, expected: str, actual: str) -> dict[str, Any]:
    try:
        rel = file_path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        rel = file_path.as_posix()
    return {
        "req_id": req_id,
        "file": rel,
        "line": line,
        "expected": expected,
        "actual": actual,
    }


def find_yaml_field_line(text: str, key: str, value: str) -> int:
    pat = re.compile(rf"^\s*(?:-\s*)?{re.escape(key)}:\s*['\"]?{re.escape(value)}['\"]?\s*(?:#.*)?$")
    for idx, raw_line in enumerate(text.splitlines(), start=1):
        if pat.match(raw_line):
            return idx
    return 1


def find_markdown_token_line(text: str, token: str) -> int:
    needle = f"**{token}**"
    for idx, raw_line in enumerate(text.splitlines(), start=1):
        if needle in raw_line:
            return idx
    return 1


def compile_deny_name_pattern(name: str) -> re.Pattern[str]:
    # Matches exact names across punctuation (e.g. "Ltd."), snake_case, kebab-case, URLs,
    # camelCase/PascalCase, and acronym-to-PascalCase (e.g. "ACMECell") without matching inside lowercase words.
    escaped = re.escape(name)
    return re.compile(
        rf"(?:^|(?<=[^A-Za-z0-9])|(?<=_)|(?<=[a-z])(?=[A-Z]))"
        rf"(?i:{escaped})"
        rf"(?:$|(?=[^A-Za-z0-9])|(?=_)|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z]))"
    )


def load_yaml_list(path: Path, root: Path, faults: list[dict[str, Any]]) -> list[Any]:
    if not path.exists():
        faults.append(make_fault("SCHEMA", path, root, 1, "existing YAML file", "file missing"))
        return []
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        faults.append(make_fault("SCHEMA", path, root, 1, "valid YAML syntax", str(exc)))
        return []
    if not isinstance(data, list) or not data:
        faults.append(make_fault("SCHEMA", path, root, 1, "non-empty YAML list", type(data).__name__))
        return []
    return data


def _extract_inventory_defects(inventory_path: Path) -> set[str]:
    if not inventory_path.exists():
        return set()
    return set(INVENTORY_DEF_RE.findall(inventory_path.read_text(encoding="utf-8")))


def _detect_dependency_cycles(
    all_reqs: dict[str, tuple[dict[str, Any], Path, int]],
    globe_dir: Path,
    faults: list[dict[str, Any]],
) -> None:
    color: dict[str, int] = {req_id: 0 for req_id in all_reqs}
    stack: list[str] = []
    reported_cycles: set[tuple[str, ...]] = set()

    def dfs(node: str) -> None:
        color[node] = 1
        stack.append(node)
        rec, req_file, line_no = all_reqs[node]
        deps = rec.get("depends_on")
        if isinstance(deps, list):
            for dep in deps:
                if dep not in all_reqs or dep == node:
                    continue
                if color[dep] == 1:
                    cycle_start = stack.index(dep)
                    cycle = stack[cycle_start:] + [dep]
                    canonical = tuple(sorted(set(cycle)))
                    if canonical not in reported_cycles:
                        reported_cycles.add(canonical)
                        faults.append(
                            make_fault(
                                node,
                                req_file,
                                globe_dir,
                                line_no,
                                "acyclic depends_on graph",
                                f"cycle detected: {' -> '.join(cycle)}",
                            )
                        )
                elif color[dep] == 0:
                    dfs(dep)
        stack.pop()
        color[node] = 2

    for req_id in sorted(all_reqs.keys()):
        if color[req_id] == 0:
            dfs(req_id)


def _iter_hygiene_files(globe_dir: Path, extra_scan: list[Path] | None) -> tuple[list[Path], list[Path]]:
    files: list[Path] = []
    missing_extra: list[Path] = []
    seen: set[Path] = set()

    for scan_path in sorted(globe_dir.rglob("*")):
        if any(part in SKIP_DIR_NAMES for part in scan_path.relative_to(globe_dir).parts):
            continue
        if scan_path.is_file() and scan_path.suffix.lower() in SCANNED_EXTENSIONS:
            resolved = scan_path.resolve()
            if resolved not in seen:
                seen.add(resolved)
                files.append(scan_path)

    for extra in extra_scan or []:
        if not extra.exists():
            missing_extra.append(extra)
            continue
        if extra.is_file():
            resolved = extra.resolve()
            if resolved not in seen:
                seen.add(resolved)
                files.append(extra)
        elif extra.is_dir():
            for scan_path in sorted(extra.rglob("*")):
                if any(part in SKIP_DIR_NAMES for part in scan_path.relative_to(extra).parts):
                    continue
                if scan_path.is_file() and scan_path.suffix.lower() in SCANNED_EXTENSIONS:
                    resolved = scan_path.resolve()
                    if resolved not in seen:
                        seen.add(resolved)
                        files.append(scan_path)

    return files, missing_extra


def validate_globe_stage2(
    globe_dir: Path,
    names_file: Path | None = None,
    extra_scan: list[Path] | None = None,
    require_names_file: bool | None = None,
) -> list[dict[str, Any]]:
    faults: list[dict[str, Any]] = []
    stage1_cap_path = globe_dir / "stage1" / "CAPABILITY-MATRIX.yaml"
    stage1_inv_path = globe_dir / "stage1" / "INVENTORY.md"
    req_dir = globe_dir / "stage2" / "spec" / "requirements"
    cov_path = req_dir / "PG-COVERAGE.yaml"
    acc_dir = globe_dir / "stage2" / "acceptance"
    manifest_path = acc_dir / "feature-manifest.tsv"

    # 1. Load Stage 1 capabilities & RED defect classes
    stage1_caps = load_yaml_list(stage1_cap_path, globe_dir, faults)
    stage1_raw = stage1_cap_path.read_text(encoding="utf-8") if stage1_cap_path.exists() else ""
    cap_decisions: dict[str, str] = {}
    for entry in stage1_caps:
        if not isinstance(entry, dict):
            faults.append(make_fault("SCHEMA", stage1_cap_path, globe_dir, 1, "YAML mapping", type(entry).__name__))
            continue
        cap_id = entry.get("cap")
        decision = entry.get("decision")
        line_no = find_yaml_field_line(stage1_raw, "cap", str(cap_id)) if isinstance(cap_id, str) else 1
        if not isinstance(cap_id, str) or not CAP_ID_RE.match(cap_id):
            faults.append(make_fault(str(cap_id), stage1_cap_path, globe_dir, line_no, "CAP-PG-NNN", str(cap_id)))
            continue
        if cap_id in cap_decisions:
            faults.append(
                make_fault(cap_id, stage1_cap_path, globe_dir, line_no, "unique capability ID", f"duplicate {cap_id}")
            )
        if decision not in {"keep", "change", "drop", "later"}:
            faults.append(
                make_fault(cap_id, stage1_cap_path, globe_dir, line_no, "keep|change|drop|later", str(decision))
            )
        cap_decisions[cap_id] = str(decision)

    inventory_defects = _extract_inventory_defects(stage1_inv_path)
    cited_defects: set[str] = set()

    # 2. Load & validate all Stage 2 PG-*.yaml requirement files
    req_files = sorted(p for p in req_dir.glob("PG-*.yaml") if p.name != "PG-COVERAGE.yaml")
    if not req_files:
        faults.append(make_fault("SCHEMA", req_dir, globe_dir, 1, ">= 1 PG-*.yaml requirement files", "0 files"))

    all_reqs: dict[str, tuple[dict[str, Any], Path, int]] = {}
    for req_file in req_files:
        raw_text = req_file.read_text(encoding="utf-8")
        records = load_yaml_list(req_file, globe_dir, faults)
        for rec in records:
            if not isinstance(rec, dict):
                faults.append(make_fault("SCHEMA", req_file, globe_dir, 1, "YAML mapping", type(rec).__name__))
                continue
            req_id = str(rec.get("id", "UNKNOWN"))
            line_no = find_yaml_field_line(raw_text, "id", req_id) if req_id != "UNKNOWN" else 1

            missing = REQUIRED_REQ_KEYS - set(rec.keys())
            extra = set(rec.keys()) - REQUIRED_REQ_KEYS
            if missing or extra:
                faults.append(
                    make_fault(
                        req_id,
                        req_file,
                        globe_dir,
                        line_no,
                        f"exact keys {sorted(REQUIRED_REQ_KEYS)}",
                        f"missing={sorted(missing)} extra={sorted(extra)}",
                    )
                )

            if not REQ_ID_RE.match(req_id):
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "REQ-PG-<AREA>-NNN", req_id))
            elif req_id in all_reqs:
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "unique REQ ID", f"duplicate {req_id}"))
            else:
                all_reqs[req_id] = (rec, req_file, line_no)

            title = rec.get("title")
            if not isinstance(title, str) or not title.strip():
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "non-empty title", str(title)))

            slc = rec.get("slice")
            if not isinstance(slc, str) or not slc.strip():
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "non-empty slice", str(slc)))

            oq = rec.get("open_question")
            if oq is not None and (not isinstance(oq, str) or not oq.strip()):
                faults.append(
                    make_fault(req_id, req_file, globe_dir, line_no, "null or non-empty open_question", str(oq))
                )

            kind = rec.get("kind")
            measure = rec.get("measure")
            if kind not in {"prescriptive", "performance"}:
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "prescriptive|performance", str(kind)))
            elif kind == "performance" and (not isinstance(measure, str) or not measure.strip()):
                faults.append(
                    make_fault(req_id, req_file, globe_dir, line_no, "non-empty performance measure", str(measure))
                )
            elif kind == "prescriptive" and measure is not None:
                faults.append(
                    make_fault(req_id, req_file, globe_dir, line_no, "measure: null for prescriptive", str(measure))
                )

            stmt = rec.get("statement")
            if not isinstance(stmt, str) or not stmt.strip():
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "non-empty statement", str(stmt)))
            else:
                for term, pat in BANNED_VAGUE_PATTERNS:
                    if pat.search(stmt):
                        faults.append(
                            make_fault(
                                req_id,
                                req_file,
                                globe_dir,
                                line_no,
                                f"statement without banned vague word '{term}'",
                                f"found '{term}' in statement",
                            )
                        )
                for term, pat in BANNED_CLOUD_PATTERNS:
                    if pat.search(stmt):
                        faults.append(
                            make_fault(
                                req_id,
                                req_file,
                                globe_dir,
                                line_no,
                                f"cloud-neutral statement without '{term}'",
                                f"found cloud provider '{term}' in statement",
                            )
                        )

            sources = rec.get("source")
            if not isinstance(sources, list) or not sources:
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "non-empty source list", str(sources)))
            else:
                for src in sources:
                    if not isinstance(src, str) or not VALID_SOURCE_RE.match(src):
                        faults.append(make_fault(req_id, req_file, globe_dir, line_no, "valid source ID", str(src)))
                        continue
                    if CAP_ID_RE.match(src) and cap_decisions and src not in cap_decisions:
                        faults.append(
                            make_fault(req_id, req_file, globe_dir, line_no, "CAP-PG-NNN present in Stage 1 matrix", src)
                        )
                    if DEF_ID_RE.match(src):
                        if inventory_defects and src not in inventory_defects:
                            faults.append(
                                make_fault(req_id, req_file, globe_dir, line_no, "DEF-PG-NN present in INVENTORY.md", src)
                            )
                        else:
                            cited_defects.add(src)

            acc = rec.get("acceptance")
            if not isinstance(acc, list) or not acc:
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, ">= 1 acceptance item", str(acc)))
            else:
                for item in acc:
                    if not isinstance(item, dict) or not all(
                        isinstance(item.get(k), str) and item[k].strip() for k in ("given", "when", "then")
                    ):
                        faults.append(
                            make_fault(req_id, req_file, globe_dir, line_no, "given/when/then strings", str(item))
                        )

            status = rec.get("status")
            evidence = rec.get("evidence")
            if status not in {"draft", "verified", "closed"}:
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "draft|verified|closed", str(status)))
            elif status in {"verified", "closed"}:
                has_evidence = (
                    (isinstance(evidence, str) and bool(evidence.strip()))
                    or (isinstance(evidence, list) and bool(evidence))
                    or (isinstance(evidence, dict) and bool(evidence))
                )
                if not has_evidence:
                    faults.append(
                        make_fault(
                            req_id,
                            req_file,
                            globe_dir,
                            line_no,
                            f"non-empty evidence for status={status}",
                            str(evidence),
                        )
                    )

    inv_text = stage1_inv_path.read_text(encoding="utf-8") if stage1_inv_path.exists() else ""
    for missing_def in sorted(inventory_defects - cited_defects):
        faults.append(
            make_fault(
                missing_def,
                stage1_inv_path,
                globe_dir,
                find_markdown_token_line(inv_text, missing_def),
                f"{missing_def} cited by >= 1 Stage 2 requirement",
                f"uncited blacklist defect {missing_def}",
            )
        )

    # 3. Validate depends_on references & acyclicity
    for req_id, (rec, req_file, line_no) in all_reqs.items():
        deps = rec.get("depends_on")
        if not isinstance(deps, list):
            faults.append(make_fault(req_id, req_file, globe_dir, line_no, "list for depends_on", str(deps)))
            continue
        seen_deps: set[str] = set()
        for dep in deps:
            if not isinstance(dep, str) or dep == req_id or dep not in all_reqs:
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "existing non-self REQ ID", str(dep)))
            elif dep in seen_deps:
                faults.append(make_fault(req_id, req_file, globe_dir, line_no, "unique depends_on IDs", f"duplicate {dep}"))
            else:
                seen_deps.add(dep)
    _detect_dependency_cycles(all_reqs, globe_dir, faults)

    # 4. Validate 100% Stage 1 -> Stage 2 coverage
    cov_entries = load_yaml_list(cov_path, globe_dir, faults)
    cov_raw = cov_path.read_text(encoding="utf-8") if cov_path.exists() else ""
    covered_caps: set[str] = set()
    covered_reqs: set[str] = set()
    for entry in cov_entries:
        if not isinstance(entry, dict):
            faults.append(make_fault("SCHEMA", cov_path, globe_dir, 1, "YAML mapping", type(entry).__name__))
            continue
        cap_id = str(entry.get("cap", "UNKNOWN"))
        line_no = find_yaml_field_line(cov_raw, "cap", cap_id)
        if cap_id in covered_caps:
            faults.append(
                make_fault(cap_id, cov_path, globe_dir, line_no, "unique cap coverage entry", f"duplicate {cap_id}")
            )
        covered_caps.add(cap_id)
        if cap_id not in cap_decisions:
            faults.append(
                make_fault(cap_id, cov_path, globe_dir, line_no, "cap present in Stage 1 matrix", f"unknown {cap_id}")
            )
            continue
        dec = entry.get("decision")
        if dec != cap_decisions[cap_id]:
            faults.append(
                make_fault(cap_id, cov_path, globe_dir, line_no, f"decision={cap_decisions[cap_id]}", f"decision={dec}")
            )
        reqs = entry.get("requirements")
        reason = entry.get("reason_if_none")
        if not isinstance(reqs, list):
            faults.append(make_fault(cap_id, cov_path, globe_dir, line_no, "list for requirements", str(reqs)))
            continue
        if dec in {"keep", "change"}:
            if not reqs:
                faults.append(make_fault(cap_id, cov_path, globe_dir, line_no, ">= 1 mapped REQ ID", "empty requirements"))
            if reason is not None:
                faults.append(
                    make_fault(
                        cap_id,
                        cov_path,
                        globe_dir,
                        line_no,
                        "reason_if_none: null for keep/change",
                        str(reason),
                    )
                )
            seen_in_cap: set[str] = set()
            for r in reqs:
                if not isinstance(r, str) or r not in all_reqs:
                    faults.append(make_fault(cap_id, cov_path, globe_dir, line_no, "existing REQ ID", str(r)))
                elif r in seen_in_cap:
                    faults.append(
                        make_fault(cap_id, cov_path, globe_dir, line_no, "unique REQ IDs per cap", f"duplicate {r}")
                    )
                else:
                    seen_in_cap.add(r)
                    covered_reqs.add(r)
        else:
            if reqs:
                faults.append(
                    make_fault(cap_id, cov_path, globe_dir, line_no, "empty requirements for drop/later", str(reqs))
                )
            if not isinstance(reason, str) or not reason.strip():
                faults.append(make_fault(cap_id, cov_path, globe_dir, line_no, "non-empty reason_if_none", str(reason)))

    for missing_cap in sorted(set(cap_decisions.keys()) - covered_caps):
        faults.append(make_fault(missing_cap, cov_path, globe_dir, 1, "coverage entry for Stage 1 cap", f"missing {missing_cap}"))

    for orphan_req in sorted(set(all_reqs.keys()) - covered_reqs):
        _, rfile, rline = all_reqs[orphan_req]
        faults.append(make_fault(orphan_req, rfile, globe_dir, rline, "REQ referenced by PG-COVERAGE.yaml", f"orphan {orphan_req}"))

    # 5. Strict Gherkin .feature parser & feature-manifest.tsv parity
    feature_files = sorted(acc_dir.glob("*.feature"))
    if not feature_files:
        faults.append(make_fault("BDD", acc_dir, globe_dir, 1, ">= 1 .feature files", "0 files"))

    tagged_reqs: dict[str, tuple[Path, int]] = {}
    actual_manifest: dict[str, tuple[int, list[str]]] = {}
    for fpath in feature_files:
        lines = fpath.read_text(encoding="utf-8").splitlines()
        scenario_count = 0
        file_tags: list[str] = []
        pending_req_tags: list[tuple[str, int]] = []
        current_req: tuple[str, int] | None = None
        in_scenario = False
        current_is_outline = False
        in_examples = False
        seen_examples = False
        examples_rows = 0
        seen_steps: set[str] = set()
        step_phase = 0  # 0=none, 1=Given, 2=When, 3=Then
        has_feature_header = False
        in_docstring = False

        def flush_scenario() -> None:
            if current_req is not None:
                r_id, r_ln = current_req
                for kw in ("Given", "When", "Then"):
                    if kw not in seen_steps:
                        faults.append(
                            make_fault(r_id, fpath, globe_dir, r_ln, f"scenario containing '{kw}' step", f"missing '{kw}'")
                        )
                if current_is_outline and (not seen_examples or examples_rows < 2):
                    faults.append(
                        make_fault(
                            r_id,
                            fpath,
                            globe_dir,
                            r_ln,
                            "Scenario Outline with Examples header and >= 1 data row",
                            f"seen_examples={seen_examples} rows={examples_rows}",
                        )
                    )

        for idx, raw in enumerate(lines, start=1):
            stripped = raw.strip()
            if stripped.startswith('"""'):
                in_docstring = not in_docstring
                continue
            if in_docstring or not stripped or stripped.startswith("#"):
                continue

            if stripped.startswith("Feature:"):
                if pending_req_tags:
                    for tag_id, tag_ln in pending_req_tags:
                        faults.append(make_fault(tag_id, fpath, globe_dir, tag_ln, "@REQ-PG-* tag above Scenario", "tag above Feature"))
                    pending_req_tags = []
                title_part = stripped[len("Feature:") :].strip()
                if not title_part:
                    faults.append(make_fault("BDD", fpath, globe_dir, idx, "non-empty Feature title", stripped))
                has_feature_header = True
                continue

            if stripped.startswith("@"):
                tokens = stripped.split()
                for token in tokens:
                    if not token.startswith("@"):
                        faults.append(make_fault("BDD", fpath, globe_dir, idx, "valid @tag token", token))
                    elif token.startswith("@REQ-PG-"):
                        pending_req_tags.append((token[1:], idx))
                continue

            if stripped.startswith("Scenario:") or stripped.startswith("Scenario Outline:"):
                flush_scenario()
                if not has_feature_header:
                    faults.append(make_fault("BDD", fpath, globe_dir, idx, "Feature: header before Scenario", stripped))
                in_scenario = True
                current_is_outline = stripped.startswith("Scenario Outline:")
                prefix = "Scenario Outline:" if current_is_outline else "Scenario:"
                if not stripped[len(prefix) :].strip():
                    faults.append(make_fault("BDD", fpath, globe_dir, idx, f"non-empty {prefix} title", stripped))
                scenario_count += 1
                seen_steps = set()
                in_examples = False
                seen_examples = False
                examples_rows = 0
                step_phase = 0
                if not pending_req_tags:
                    faults.append(make_fault("BDD", fpath, globe_dir, idx, "@REQ-PG-* tag above Scenario", "untagged Scenario"))
                    current_req = None
                else:
                    if len(pending_req_tags) > 1:
                        tags_str = ", ".join(t for t, _ in pending_req_tags)
                        faults.append(
                            make_fault(
                                pending_req_tags[0][0],
                                fpath,
                                globe_dir,
                                idx,
                                "single @REQ-PG-* tag per atomic Scenario",
                                f"stacked tags: {tags_str}",
                            )
                        )
                    for tag_id, tag_ln in pending_req_tags:
                        if tag_id not in all_reqs:
                            faults.append(make_fault(tag_id, fpath, globe_dir, tag_ln, "known REQ-PG-* ID", f"unknown @{tag_id}"))
                        elif tag_id in tagged_reqs:
                            prev_file, prev_ln = tagged_reqs[tag_id]
                            faults.append(
                                make_fault(
                                    tag_id,
                                    fpath,
                                    globe_dir,
                                    tag_ln,
                                    "unique @REQ-PG-* tag across .feature suite",
                                    f"duplicate @{tag_id} (already in {prev_file.name}:{prev_ln})",
                                )
                            )
                        else:
                            tagged_reqs[tag_id] = (fpath, tag_ln)
                        file_tags.append(tag_id)
                    current_req = pending_req_tags[0]
                    pending_req_tags = []
                continue

            if stripped.startswith("Examples:") or stripped.startswith("Scenarios:"):
                if not current_is_outline:
                    faults.append(make_fault("BDD", fpath, globe_dir, idx, "Examples only under Scenario Outline", stripped))
                in_examples = True
                seen_examples = True
                examples_rows = 0
                continue

            if stripped.startswith("|"):
                if in_examples:
                    examples_rows += 1
                continue

            if stripped.startswith(("Given ", "When ", "Then ", "And ", "But ")):
                if not in_scenario or in_examples:
                    r_id = current_req[0] if current_req else "BDD"
                    faults.append(make_fault(r_id, fpath, globe_dir, idx, "step inside Scenario before Examples", stripped))
                    continue

            if stripped.startswith("Given "):
                if step_phase > 1:
                    r_id = current_req[0] if current_req else "BDD"
                    faults.append(make_fault(r_id, fpath, globe_dir, idx, "Given before When/Then", stripped))
                step_phase = max(step_phase, 1)
                seen_steps.add("Given")
            elif stripped.startswith("When "):
                if step_phase == 0 or step_phase > 2:
                    r_id = current_req[0] if current_req else "BDD"
                    faults.append(make_fault(r_id, fpath, globe_dir, idx, "When after Given and before Then", stripped))
                step_phase = max(step_phase, 2)
                seen_steps.add("When")
            elif stripped.startswith("Then "):
                if step_phase < 2:
                    r_id = current_req[0] if current_req else "BDD"
                    faults.append(make_fault(r_id, fpath, globe_dir, idx, "Then after When", stripped))
                step_phase = 3
                seen_steps.add("Then")
            elif stripped.startswith("And ") or stripped.startswith("But "):
                if step_phase == 0:
                    r_id = current_req[0] if current_req else "BDD"
                    faults.append(make_fault(r_id, fpath, globe_dir, idx, "And/But after Given/When/Then", stripped))

        flush_scenario()
        if not has_feature_header:
            faults.append(make_fault("BDD", fpath, globe_dir, 1, "Feature: header in .feature file", "missing Feature:"))
        if pending_req_tags:
            for tag_id, tag_ln in pending_req_tags:
                faults.append(
                    make_fault(tag_id, fpath, globe_dir, tag_ln, "Scenario following @REQ-PG-* tag", f"dangling @{tag_id} at EOF")
                )
        actual_manifest[fpath.name] = (scenario_count, file_tags)

    for missing_bdd in sorted(set(all_reqs.keys()) - set(tagged_reqs.keys())):
        _, rfile, rline = all_reqs[missing_bdd]
        faults.append(
            make_fault(
                missing_bdd,
                rfile,
                globe_dir,
                rline,
                f"@{missing_bdd} scenario in acceptance/*.feature",
                "no matching .feature scenario",
            )
        )

    if not manifest_path.exists():
        faults.append(make_fault("BDD", manifest_path, globe_dir, 1, "feature-manifest.tsv", "file missing"))
    else:
        mlines = [ln for ln in manifest_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
        if not mlines or mlines[0] != "file\tscenarios\treq_tags":
            faults.append(
                make_fault(
                    "BDD",
                    manifest_path,
                    globe_dir,
                    1,
                    "header 'file\\tscenarios\\treq_tags'",
                    mlines[0] if mlines else "empty file",
                )
            )
        seen_files: set[str] = set()
        for idx, row in enumerate(mlines[1:], start=2):
            parts = row.split("\t")
            if len(parts) != 3:
                faults.append(make_fault("BDD", manifest_path, globe_dir, idx, "3 tab-separated columns", row))
                continue
            fname, sc_str, tags_str = parts
            if fname in seen_files:
                faults.append(make_fault("BDD", manifest_path, globe_dir, idx, "unique manifest row per file", f"duplicate {fname}"))
                continue
            seen_files.add(fname)
            if fname not in actual_manifest:
                faults.append(make_fault("BDD", manifest_path, globe_dir, idx, "existing .feature file", fname))
                continue
            exp_count, exp_tags = actual_manifest[fname]
            if str(exp_count) != sc_str or ",".join(exp_tags) != tags_str:
                faults.append(
                    make_fault(
                        "BDD",
                        manifest_path,
                        globe_dir,
                        idx,
                        f"{exp_count}\\t{','.join(exp_tags)}",
                        f"{sc_str}\\t{tags_str}",
                    )
                )
        for unlisted in sorted(set(actual_manifest.keys()) - seen_files):
            faults.append(
                make_fault("BDD", manifest_path, globe_dir, 1, f"manifest row for {unlisted}", "missing from feature-manifest.tsv")
            )

    # 6. Public MIT Hygiene Scan (secrets + fail-closed external deny-list PACT_NAMES_FILE)
    enforce_names = require_names_file if require_names_file is not None else (os.environ.get("PACT_GATE") == "1")
    deny_names: list[tuple[str, re.Pattern[str]]] = []
    if names_file is not None:
        if not names_file.exists() or not names_file.is_file():
            faults.append(
                make_fault(
                    "REQ-PG-XSEC-002",
                    names_file,
                    globe_dir,
                    1,
                    "existing non-empty PACT_NAMES_FILE",
                    f"missing names file: {names_file}",
                )
            )
        else:
            for raw_name in names_file.read_text(encoding="utf-8").splitlines():
                cleaned = raw_name.strip()
                if cleaned and not cleaned.startswith("#"):
                    deny_names.append((cleaned, compile_deny_name_pattern(cleaned)))
            if not deny_names:
                faults.append(
                    make_fault(
                        "REQ-PG-XSEC-002",
                        names_file,
                        globe_dir,
                        1,
                        ">= 1 active deny-list entry in PACT_NAMES_FILE",
                        "0 active entries in names file",
                    )
                )
    elif enforce_names:
        faults.append(
            make_fault(
                "REQ-PG-XSEC-002",
                globe_dir,
                globe_dir,
                1,
                "PACT_NAMES_FILE supplied when PACT_GATE=1",
                "names_file not configured under PACT_GATE=1",
            )
        )

    scan_files, missing_extra = _iter_hygiene_files(globe_dir, extra_scan)
    for missing_path in missing_extra:
        faults.append(
            make_fault(
                "REQ-PG-XSEC-002",
                missing_path,
                globe_dir,
                1,
                "existing --extra-scan path",
                f"missing extra-scan target: {missing_path}",
            )
        )

    for scan_path in scan_files:
        is_lockfile = scan_path.name == "package-lock.json"
        content = scan_path.read_text(encoding="utf-8", errors="ignore")
        for line_idx, line_text in enumerate(content.splitlines(), start=1):
            for secret_name, pat in SECRET_PATTERNS:
                if pat.search(line_text):
                    faults.append(
                        make_fault(
                            "REQ-PG-XSEC-002",
                            scan_path,
                            globe_dir,
                            line_idx,
                            f"zero secret tokens ({secret_name})",
                            f"matched secret pattern {secret_name}",
                        )
                    )
            if is_lockfile and LOCKFILE_INTEGRITY_RE.match(line_text):
                continue
            for _, pat in deny_names:
                if pat.search(line_text):
                    faults.append(
                        make_fault(
                            "REQ-PG-XSEC-002",
                            scan_path,
                            globe_dir,
                            line_idx,
                            "zero deny-listed customer/organisation names",
                            "matched deny-listed name entry",
                        )
                    )

    return faults


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate PACT Globe Stage 2 spec, BDD parity, and public MIT hygiene.")
    default_root = Path(__file__).resolve().parents[2]
    parser.add_argument("--root", type=Path, default=default_root, help="Path to docs/globe directory")
    parser.add_argument(
        "--names-file",
        type=Path,
        default=Path(os.environ["PACT_NAMES_FILE"]) if os.environ.get("PACT_NAMES_FILE") else None,
        help="External file listing forbidden real customer/org names (one per line); fail-closed if set or PACT_GATE=1",
    )
    parser.add_argument(
        "--extra-scan",
        type=Path,
        nargs="*",
        default=[],
        help="Additional files or directories outside docs/globe to scan for secrets and deny-listed names",
    )
    args = parser.parse_args(argv)

    faults = validate_globe_stage2(args.root, names_file=args.names_file, extra_scan=args.extra_scan)
    if faults:
        for fault in faults:
            print(json.dumps(fault, sort_keys=True))
        return 1

    print(json.dumps({"status": "ok", "root": args.root.as_posix(), "faults": 0}))
    return 0


if __name__ == "__main__":
    sys.exit(main())

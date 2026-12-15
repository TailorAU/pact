#!/usr/bin/env node
/**
 * PACT Globe Lean 4.36.0 `.olean` & Source Bundle Manifest Generator / Verifier.
 *
 * Modes:
 *   node globe/proofs/verify-olean-manifest.mjs --write
 *   node globe/proofs/verify-olean-manifest.mjs --check [--strict-olean] [--check-sources-only] [--json]
 *
 * Guarantees:
 * - Deterministic OS-independent `sourceBundleDigest` (LF-normalized text hashing) across all
 *   PactPhysics and PactSolarPhysics `.lean` sources, `lakefile.toml`, and `lean-toolchain`.
 * - Per-module `.olean` SHA-256 digests (`oleanDigests`) and `oleanBundleDigest`.
 * - Lean `.olean` magic header validation (`0x6f 0x6c 0x65 0x61 0x6e` = "olean") on every compiled artifact.
 * - Kernel axiom audit (`lake env lean PactPhysics/Audit.lean` & `PactSolarPhysics/Audit.lean`) verifying
 *   ZERO `sorryAx`, ZERO `Lean.ofReduceBool` (`native_decide`), ZERO `Lean.trustCompiler`, and ONLY
 *   standard Lean kernel axioms (`propext`, `Classical.choice`, `Quot.sound`).
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROOFS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = path.join(PROOFS_DIR, "olean-manifest.json");
const OLEAN_ROOT = path.join(PROOFS_DIR, ".lake", "build", "lib", "lean");
const OLEAN_MAGIC = Buffer.from("olean", "ascii");
const ALLOWED_AXIOMS = new Set(["propext", "Classical.choice", "Quot.sound"]);

function canonicalizeJcs(value) {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Non-finite number in JCS");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (t === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((el) => (el === undefined ? "null" : canonicalizeJcs(el))).join(",")}]`;
  }
  if (t === "object") {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts = [];
    for (const k of keys) {
      if (value[k] !== undefined) {
        parts.push(`${JSON.stringify(k)}:${canonicalizeJcs(value[k])}`);
      }
    }
    return `{${parts.join(",")}}`;
  }
  throw new TypeError(`Unsupported type in JCS: ${t}`);
}

function sha256Hex(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

function sha256Jcs(value) {
  return `sha256:${sha256Hex(Buffer.from(canonicalizeJcs(value), "utf8"))}`;
}

function walkMatchingFiles(rootDir, baseDir, predicate, out) {
  if (!fs.existsSync(rootDir)) return;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkMatchingFiles(full, baseDir, predicate, out);
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).replace(/\\/g, "/");
      if (predicate(rel)) {
        out.push({ full, rel });
      }
    }
  }
}

function collectSourceFiles() {
  const entries = [];
  const fixedFiles = ["lakefile.toml", "lean-toolchain", "PactPhysics.lean", "PactSolarPhysics.lean"];
  for (const rel of fixedFiles) {
    const full = path.join(PROOFS_DIR, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`Required Lean source/config file missing: ${rel}`);
    }
    entries.push({ full, rel });
  }
  walkMatchingFiles(
    path.join(PROOFS_DIR, "PactPhysics"),
    PROOFS_DIR,
    (rel) => rel.endsWith(".lean"),
    entries,
  );
  walkMatchingFiles(
    path.join(PROOFS_DIR, "PactSolarPhysics"),
    PROOFS_DIR,
    (rel) => rel.endsWith(".lean"),
    entries,
  );
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const sourceFiles = entries.map(({ full, rel }) => {
    const raw = fs.readFileSync(full, "utf8");
    const normalized = raw.replace(/\r\n/g, "\n");
    const buf = Buffer.from(normalized, "utf8");
    return {
      relativePath: rel,
      sha256: `sha256:${sha256Hex(buf)}`,
      bytes: buf.byteLength,
    };
  });

  const sourceBundleDigest = sha256Jcs(
    sourceFiles.map((f) => ({ relativePath: f.relativePath, sha256: f.sha256 })),
  );
  return { sourceFiles, sourceBundleDigest };
}

function collectOleanDigests() {
  if (!fs.existsSync(OLEAN_ROOT)) {
    throw new Error(`Compiled .olean output directory not found: ${OLEAN_ROOT} (run 'lake build' first)`);
  }
  const entries = [];
  walkMatchingFiles(
    OLEAN_ROOT,
    OLEAN_ROOT,
    (rel) =>
      rel.endsWith(".olean") &&
      (rel === "PactPhysics.olean" ||
        rel === "PactSolarPhysics.olean" ||
        rel.startsWith("PactPhysics/") ||
        rel.startsWith("PactSolarPhysics/")),
    entries,
  );
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const oleanDigests = entries.map(({ full, rel }) => {
    const buf = fs.readFileSync(full);
    if (buf.byteLength < OLEAN_MAGIC.byteLength || !buf.subarray(0, OLEAN_MAGIC.byteLength).equals(OLEAN_MAGIC)) {
      throw new Error(`Invalid Lean .olean magic header in ${rel}`);
    }
    const moduleName = rel.slice(0, -".olean".length).replace(/\//g, ".");
    return {
      module: moduleName,
      relativePath: rel,
      sha256: `sha256:${sha256Hex(buf)}`,
      bytes: buf.byteLength,
    };
  });

  if (oleanDigests.length === 0) {
    throw new Error("No PactPhysics / PactSolarPhysics .olean artifacts found");
  }

  const oleanBundleDigest = sha256Jcs(oleanDigests);
  return { oleanDigests, oleanBundleDigest };
}

function resolveLakeExecutable() {
  const probe = spawnSync("lake", ["--version"], {
    cwd: PROOFS_DIR,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (probe.status === 0) {
    return "lake";
  }
  const elanBin = path.join(os.homedir(), ".elan", "bin", process.platform === "win32" ? "lake.exe" : "lake");
  if (fs.existsSync(elanBin)) {
    return elanBin;
  }
  throw new Error("Could not locate 'lake' executable on PATH or under ~/.elan/bin");
}

function runAuditFile(lakeExe, auditRelPath) {
  const res = spawnSync(lakeExe, ["env", "lean", auditRelPath], {
    cwd: PROOFS_DIR,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(
      `Lean kernel audit failed for ${auditRelPath} (exit ${res.status}): ${(res.stderr || res.stdout || "").trim().slice(0, 600)}`,
    );
  }
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (/\bsorryAx\b/.test(combined)) {
    throw new Error(`Forbidden axiom 'sorryAx' detected in ${auditRelPath}`);
  }
  if (/\bLean\.ofReduceBool\b|\bLean\.trustCompiler\b/.test(combined)) {
    throw new Error(`Forbidden native_decide/trustCompiler axiom detected in ${auditRelPath}`);
  }

  // Normalize multi-line Lean axiom output before matching theorem entries
  const normalized = combined.replace(/\r?\n[ \t]+/g, " ");
  const entryRe = /'([^']+)'\s+(?:depends on axioms:\s*\[([^\]]*)\]|does not depend on any axioms)/g;
  const auditedTheorems = [];
  for (const match of normalized.matchAll(entryRe)) {
    const symbol = match[1];
    const rawAxioms = match[2] ?? "";
    const axioms = rawAxioms
      .split(",")
      .map((a) => a.trim())
      .filter((a) => a.length > 0);
    for (const ax of axioms) {
      if (!ALLOWED_AXIOMS.has(ax)) {
        throw new Error(`Disallowed axiom '${ax}' on theorem '${symbol}' in ${auditRelPath}`);
      }
    }
    auditedTheorems.push({ symbol, axioms });
  }
  if (auditedTheorems.length === 0) {
    throw new Error(`No '#print axioms' entries parsed from ${auditRelPath}`);
  }
  return auditedTheorems;
}

function parseLeanVersionFromToolchain() {
  const tc = fs.readFileSync(path.join(PROOFS_DIR, "lean-toolchain"), "utf8").trim();
  const m = /v(\d+\.\d+\.\d+)/.exec(tc);
  return {
    toolchain: tc,
    leanVersion: m ? m[1] : tc,
  };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const writeMode = args.has("--write");
  const checkMode = args.has("--check");
  const strictOlean = args.has("--strict-olean");
  const checkSourcesOnly = args.has("--check-sources-only");
  const jsonOutput = args.has("--json");

  if (!writeMode && !checkMode) {
    console.error("Usage: node verify-olean-manifest.mjs (--write | --check [--strict-olean] [--check-sources-only] [--json])");
    process.exit(2);
  }

  const { toolchain, leanVersion } = parseLeanVersionFromToolchain();
  const { sourceFiles, sourceBundleDigest } = collectSourceFiles();
  const platformTag = `${process.platform}-${process.arch}`;

  if (writeMode) {
    const { oleanDigests, oleanBundleDigest } = collectOleanDigests();
    const lakeExe = resolveLakeExecutable();
    const pactPhysicsAudited = runAuditFile(lakeExe, "PactPhysics/Audit.lean");
    const pactSolarAudited = runAuditFile(lakeExe, "PactSolarPhysics/Audit.lean");

    const manifest = {
      manifestVersion: "pact-lean-olean-manifest/v1",
      leanVersion,
      toolchain,
      buildPlatform: platformTag,
      sourceBundleDigest,
      sourceFiles,
      oleanBundleDigest,
      oleanDigests,
      auditSummary: {
        pactPhysicsTheoremsAudited: pactPhysicsAudited.length,
        pactSolarPhysicsTheoremsAudited: pactSolarAudited.length,
        allowedAxioms: ["propext", "Classical.choice", "Quot.sound"],
        sorryCount: 0,
        nativeDecideCount: 0,
        customAxiomCount: 0,
      },
    };
    const manifestDigest = sha256Jcs(manifest);
    fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const summary = {
      status: "written",
      manifestPath: "globe/proofs/olean-manifest.json",
      leanVersion,
      toolchain,
      sourceFileCount: sourceFiles.length,
      oleanFileCount: oleanDigests.length,
      sourceBundleDigest,
      oleanBundleDigest,
      oleanManifestDigest: manifestDigest,
      pactPhysicsTheoremsAudited: pactPhysicsAudited.length,
      pactSolarPhysicsTheoremsAudited: pactSolarAudited.length,
    };
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  // --check mode
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(`Manifest file missing: ${MANIFEST_PATH}`);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  if (manifest.manifestVersion !== "pact-lean-olean-manifest/v1") {
    throw new Error(`Unsupported manifestVersion: ${String(manifest.manifestVersion)}`);
  }
  if (manifest.toolchain !== toolchain || manifest.leanVersion !== leanVersion) {
    throw new Error(`Toolchain mismatch: manifest=${manifest.toolchain}, disk=${toolchain}`);
  }
  if (manifest.sourceBundleDigest !== sourceBundleDigest) {
    throw new Error(
      `sourceBundleDigest mismatch: manifest=${manifest.sourceBundleDigest}, computed=${sourceBundleDigest}`,
    );
  }
  const oleanManifestDigest = sha256Jcs(manifest);

  let oleanByteMatch = "skipped";
  let oleanFileCount = 0;
  let pactPhysicsAuditedCount = null;
  let pactSolarAuditedCount = null;

  if (!checkSourcesOnly) {
    const { oleanDigests, oleanBundleDigest } = collectOleanDigests();
    oleanFileCount = oleanDigests.length;

    const expectedModules = new Set((manifest.oleanDigests ?? []).map((d) => d.module));
    const actualModules = new Set(oleanDigests.map((d) => d.module));
    if (expectedModules.size !== actualModules.size) {
      throw new Error(
        `Compiled .olean module count mismatch: expected ${expectedModules.size}, got ${actualModules.size}`,
      );
    }
    for (const mod of expectedModules) {
      if (!actualModules.has(mod)) {
        throw new Error(`Missing compiled .olean module: ${mod}`);
      }
    }

    const samePlatform = manifest.buildPlatform === platformTag;
    if (oleanBundleDigest === manifest.oleanBundleDigest) {
      oleanByteMatch = "exact";
    } else if (strictOlean || samePlatform) {
      throw new Error(
        `oleanBundleDigest mismatch on ${platformTag}: manifest=${manifest.oleanBundleDigest}, computed=${oleanBundleDigest}`,
      );
    } else {
      oleanByteMatch = `cross-platform-rebuilt (${platformTag} vs ${manifest.buildPlatform})`;
    }

    const lakeExe = resolveLakeExecutable();
    const pactPhysicsAudited = runAuditFile(lakeExe, "PactPhysics/Audit.lean");
    const pactSolarAudited = runAuditFile(lakeExe, "PactSolarPhysics/Audit.lean");
    pactPhysicsAuditedCount = pactPhysicsAudited.length;
    pactSolarAuditedCount = pactSolarAudited.length;

    if (pactPhysicsAuditedCount !== manifest.auditSummary?.pactPhysicsTheoremsAudited) {
      throw new Error(
        `PactPhysics audited theorem count mismatch: expected ${manifest.auditSummary?.pactPhysicsTheoremsAudited}, got ${pactPhysicsAuditedCount}`,
      );
    }
    if (pactSolarAuditedCount !== manifest.auditSummary?.pactSolarPhysicsTheoremsAudited) {
      throw new Error(
        `PactSolarPhysics audited theorem count mismatch: expected ${manifest.auditSummary?.pactSolarPhysicsTheoremsAudited}, got ${pactSolarAuditedCount}`,
      );
    }
  }

  const report = {
    status: "verified",
    leanVersion,
    toolchain,
    sourceBundleDigest,
    oleanBundleDigest: manifest.oleanBundleDigest,
    oleanManifestDigest,
    sourceFileCount: sourceFiles.length,
    oleanFileCount,
    oleanByteMatch,
    pactPhysicsTheoremsAudited: pactPhysicsAuditedCount,
    pactSolarPhysicsTheoremsAudited: pactSolarAuditedCount,
  };
  if (jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `OK: Lean ${leanVersion} manifest verified (${sourceFiles.length} sources, sourceBundleDigest=${sourceBundleDigest}, oleanManifestDigest=${oleanManifestDigest}, oleanByteMatch=${oleanByteMatch})`,
    );
  }
}

try {
  main();
} catch (err) {
  console.error(`VERIFY_OLEAN_MANIFEST_FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

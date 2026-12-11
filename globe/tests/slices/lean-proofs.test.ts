import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { STAGE4_CSP_TEST_CONFIG } from "../../src/gates/csp-gate.js";
import { createGlobeServer } from "../../src/server/app.js";
import { REFERENCE_EPISTEMIC_METADATA } from "../../src/server/reference-graph.js";
import {
  buildLeanProofSuiteManifest,
  LEAN_PROOF_DOMAINS,
  LEAN_PROOF_THEOREMS,
  type LeanProofSuiteManifest,
} from "../../src/slices/solar/index.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

const REPO_ROOT = path.resolve(GLOBE_PACKAGE_ROOT, "..");
const PROOFS_DIR = path.join(GLOBE_PACKAGE_ROOT, "proofs");

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function walkLeanFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".lake") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkLeanFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".lean")) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strips Lean 4 nested block comments (`/- ... -/`) and line comments (`-- ...`)
 * so forbidden-token checks inspect executable Lean code without false positives on docstrings.
 */
function stripLeanComments(source: string): string {
  let out = "";
  let i = 0;
  let blockDepth = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (blockDepth === 0 && ch === "-" && next === "-") {
      while (i < source.length && source[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "-") {
      blockDepth += 1;
      i += 2;
      continue;
    }
    if (blockDepth > 0 && ch === "-" && next === "/") {
      blockDepth -= 1;
      i += 2;
      continue;
    }
    if (blockDepth === 0) {
      out += ch;
    }
    i += 1;
  }
  return out;
}

test("Lean 4 proof suite contains zero sorry, admit, native_decide, custom axioms, or local Windows paths", () => {
  assert.equal(fs.existsSync(PROOFS_DIR), true, "Expected globe/proofs directory to exist");
  assert.equal(fs.existsSync(path.join(PROOFS_DIR, "lakefile.toml")), true);
  assert.equal(fs.existsSync(path.join(PROOFS_DIR, "lean-toolchain")), true);

  const toolchain = fs.readFileSync(path.join(PROOFS_DIR, "lean-toolchain"), "utf8").trim();
  assert.equal(toolchain, "leanprover/lean4:v4.36.0");

  const leanFiles = walkLeanFiles(PROOFS_DIR);
  assert.ok(leanFiles.length >= 10, `Expected at least 10 .lean files, found ${leanFiles.length}`);

  const forbiddenCodePatterns: readonly [string, RegExp][] = [
    ["sorry", /\bsorry\b/],
    ["admit", /\badmit\b/],
    ["native_decide", /\bnative_decide\b/],
    ["custom axiom declaration", /^\s*(?:private\s+|protected\s+)?axiom\s+/m],
    ["implemented_by attribute", /@\[[^\]]*\bimplemented_by\b/],
    ["extern attribute", /@\[[^\]]*\bextern\b/],
    ["unsafe keyword", /^\s*unsafe\s+/m],
  ];

  const windowsPathRe = /[A-Za-z]:\\/;

  for (const file of leanFiles) {
    const raw = fs.readFileSync(file, "utf8");
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
    assert.equal(windowsPathRe.test(raw), false, `Forbidden local Windows path in ${rel}`);

    const codeOnly = stripLeanComments(raw);
    for (const [label, pattern] of forbiddenCodePatterns) {
      assert.equal(pattern.test(codeOnly), false, `Forbidden Lean construct (${label}) in ${rel}`);
    }
  }
});

test("Every manifest theorem has exact 1:1 parity with Challenge.lean, Proof.lean, and Audit.lean #print axioms", () => {
  const manifest = buildLeanProofSuiteManifest();
  assert.equal(manifest.suite, "PactSolarPhysics");
  assert.equal(manifest.leanVersion, "4.36.0");
  assert.equal(manifest.stdlibOnly, true);
  assert.equal(manifest.sorryCount, 0);
  assert.equal(manifest.admitCount, 0);
  assert.equal(manifest.nativeDecideCount, 0);
  assert.equal(manifest.customAxiomCount, 0);
  assert.equal(manifest.totalTheorems, LEAN_PROOF_THEOREMS.length);
  assert.equal(manifest.verifiedTheorems, LEAN_PROOF_THEOREMS.length);
  assert.ok(manifest.totalTheorems >= 30);

  const auditPath = path.join(REPO_ROOT, manifest.auditFilePath);
  const auditCode = stripLeanComments(fs.readFileSync(auditPath, "utf8"));

  const seenIds = new Set<string>();
  for (const entry of LEAN_PROOF_THEOREMS) {
    assert.equal(seenIds.has(entry.id), false, `Duplicate theorem ID ${entry.id}`);
    seenIds.add(entry.id);
    assert.equal(entry.kernelStatus, "verified");
    assert.equal(entry.sorryCount, 0);
    assert.equal(entry.nativeDecideCount, 0);
    assert.equal(entry.leanVersion, "4.36.0");

    const proofFullPath = path.join(REPO_ROOT, entry.leanFilePath);
    assert.equal(fs.existsSync(proofFullPath), true, `Missing Lean file ${entry.leanFilePath}`);
    const proofCode = stripLeanComments(fs.readFileSync(proofFullPath, "utf8"));

    if (entry.domain !== "foundation") {
      assert.ok(entry.challengeFilePath, `Domain theorem ${entry.id} must declare challengeFilePath`);
      assert.ok(entry.challengeSpecName, `Domain theorem ${entry.id} must declare challengeSpecName`);
      const challengeFullPath = path.join(REPO_ROOT, entry.challengeFilePath);
      assert.equal(fs.existsSync(challengeFullPath), true, `Missing Challenge file ${entry.challengeFilePath}`);
      const challengeCode = stripLeanComments(fs.readFileSync(challengeFullPath, "utf8"));

      // Challenge.lean declares `def <specName> : Prop :=`
      const specDeclRe = new RegExp(`\\bdef\\s+${escapeRegExp(entry.challengeSpecName)}\\s*:\\s*Prop\\b`);
      assert.equal(
        specDeclRe.test(challengeCode),
        true,
        `Missing Challenge spec 'def ${entry.challengeSpecName} : Prop' in ${entry.challengeFilePath}`,
      );

      // Proof.lean binds `theorem <theoremName> : <specName> :=`
      const proofBindRe = new RegExp(
        `\\btheorem\\s+${escapeRegExp(entry.theoremName)}\\s*:\\s*${escapeRegExp(entry.challengeSpecName)}\\b`,
      );
      assert.equal(
        proofBindRe.test(proofCode),
        true,
        `Missing Proof binding 'theorem ${entry.theoremName} : ${entry.challengeSpecName}' in ${entry.leanFilePath}`,
      );
    } else {
      const thmRe = new RegExp(`\\btheorem\\s+${escapeRegExp(entry.theoremName)}\\b`);
      assert.equal(
        thmRe.test(proofCode),
        true,
        `Missing Foundation theorem 'theorem ${entry.theoremName}' in ${entry.leanFilePath}`,
      );
    }

    // Audit.lean must run `#print axioms <module>.<theoremName>`
    const fullLeanSymbol = `${entry.module}.${entry.theoremName}`;
    const auditLineRe = new RegExp(`#print\\s+axioms\\s+${escapeRegExp(fullLeanSymbol)}\\b`);
    assert.equal(
      auditLineRe.test(auditCode),
      true,
      `Audit.lean missing '#print axioms ${fullLeanSymbol}'`,
    );
  }
});

test("lean-proofs-manifest.ts is pure browser-safe and all reference-graph leanProofIds resolve", () => {
  const manifestSrc = fs.readFileSync(
    path.join(GLOBE_PACKAGE_ROOT, "src", "slices", "solar", "lean-proofs-manifest.ts"),
    "utf8",
  );
  assert.equal(/\bnode:[a-z0-9_-]+/i.test(manifestSrc), false, "Forbidden node:* import in lean-proofs-manifest.ts");
  assert.equal(/\bBuffer\b|\bprocess\.env\b/.test(manifestSrc), false, "Forbidden Node global in lean-proofs-manifest.ts");

  const validIds = new Set(LEAN_PROOF_THEOREMS.map((t) => t.id));
  let linkedCount = 0;
  for (const meta of Object.values(REFERENCE_EPISTEMIC_METADATA)) {
    if (meta.leanProofIds) {
      assert.ok(meta.leanProofIds.length > 0);
      for (const proofId of meta.leanProofIds) {
        assert.equal(validIds.has(proofId), true, `Unknown leanProofId '${proofId}' on ${meta.id}`);
        linkedCount += 1;
      }
    }
  }
  assert.ok(linkedCount >= 10, `Expected >= 10 verified Lean 4 proof links on reference-graph axioms, got ${linkedCount}`);
});

test("GET /api/globe/proofs serves verified Lean 4 manifest with public CORS, nosniff, filtering, and catalog registration", async () => {
  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // Full manifest
    const res = await fetch(`${base}/api/globe/proofs`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const body = (await res.json()) as LeanProofSuiteManifest;
    assert.equal(body.suite, "PactSolarPhysics");
    assert.equal(body.leanVersion, "4.36.0");
    assert.equal(body.sorryCount, 0);
    assert.equal(body.nativeDecideCount, 0);
    assert.equal(body.totalTheorems, LEAN_PROOF_THEOREMS.length);
    for (const domain of LEAN_PROOF_DOMAINS) {
      assert.ok(body.domains[domain] > 0, `Expected > 0 theorems in domain ${domain}`);
    }

    // Domain filter
    const causRes = await fetch(`${base}/api/globe/proofs?domain=causality`);
    assert.equal(causRes.status, 200);
    assert.equal(causRes.headers.get("access-control-allow-origin"), "*");
    const causBody = (await causRes.json()) as LeanProofSuiteManifest;
    assert.equal(causBody.domains.causality, causBody.totalTheorems);
    assert.equal(causBody.domains.orbital, 0);
    assert.ok(causBody.theorems.some((t) => t.theoremName === "lunar_deadman_impossible"));

    // HEAD supported with CORS
    const headRes = await fetch(`${base}/api/globe/proofs`, { method: "HEAD" });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get("access-control-allow-origin"), "*");

    // POST rejected 405 without CORS
    const postRes = await fetch(`${base}/api/globe/proofs`, { method: "POST" });
    assert.equal(postRes.status, 405);
    assert.equal(postRes.headers.get("access-control-allow-origin"), null);

    // Invalid and duplicate domain params rejected 400
    assert.equal((await fetch(`${base}/api/globe/proofs?domain=bogus`)).status, 400);
    assert.equal((await fetch(`${base}/api/globe/proofs?domain=orbital&domain=frames`)).status, 400);

    // Registered in /api/globe/catalog
    const catRes = await fetch(`${base}/api/globe/catalog`);
    assert.equal(catRes.status, 200);
    const catalog = (await catRes.json()) as {
      feeds: readonly { id: string; path: string; group: string; cors: string }[];
    };
    const proofsEntry = catalog.feeds.find((f) => f.path === "/api/globe/proofs");
    assert.ok(proofsEntry, "Expected /api/globe/proofs entry in /api/globe/catalog");
    assert.equal(proofsEntry.id, "proofs");
    assert.equal(proofsEntry.group, "epistemic-truth");
    assert.equal(proofsEntry.cors, "*");

    // Enriched axiom metadata visible in /api/globe/graph
    const graphRes = await fetch(`${base}/api/globe/graph`);
    assert.equal(graphRes.status, 200);
    const graphJson = (await graphRes.json()) as {
      metadata: Record<string, { leanProofIds?: readonly string[] }>;
    };
    assert.ok(
      (graphJson.metadata["urn:pact:axiom:conservation-of-authority"]?.leanProofIds ?? []).includes(
        "lean4:causality:lunar_deadman_impossible",
      ),
    );
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("Client Axioms drawer wires GET /api/globe/proofs and leanProofIds cleanly without innerHTML", () => {
  const appSrc = fs.readFileSync(path.join(GLOBE_PACKAGE_ROOT, "src", "client", "globe-app.ts"), "utf8");
  assert.equal(appSrc.includes('"/api/globe/proofs"'), true, "globe-app.ts must fetch /api/globe/proofs");
  assert.equal(appSrc.includes("pg-lean-verified-badge"), true, "globe-app.ts must render Lean verified badge");
  assert.equal(appSrc.includes("meta?.leanProofIds"), true, "globe-app.ts must render linked leanProofIds");
  assert.equal(/\binnerHTML\b/.test(appSrc), false, "globe-app.ts must never use innerHTML");
});

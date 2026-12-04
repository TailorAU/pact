import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

const SRC_DIR = path.join(GLOBE_PACKAGE_ROOT, "src");
const SLICES_DIR = path.join(SRC_DIR, "slices");
const BRIDGE_DIR = path.join(GLOBE_PACKAGE_ROOT, "bridge");
const JS_TS_EXT_RE = /\.(ts|tsx|mts|js|mjs)$/;

function walkFiles(dir: string, predicate: (name: string) => boolean): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function extractJsSpecifiers(sourceText: string): string[] {
  const specs: string[] = [];
  const specRe = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)["']([^"']+)["']/g;
  for (const match of sourceText.matchAll(specRe)) {
    if (match[1]) {
      specs.push(match[1]);
    }
  }
  return specs;
}

test("Architecture boundary: zero cloud provider SDK imports anywhere in globe/src or globe/bridge", () => {
  const tsFiles = walkFiles(SRC_DIR, (n) => JS_TS_EXT_RE.test(n));
  const pyFiles = walkFiles(BRIDGE_DIR, (n) => n.endsWith(".py"));
  const cloudJsRe = /^(?:@azure\/|@aws-sdk\/|@google-cloud\/)/;
  const cloudPyRe = /(?:^|\r?\n)\s*(?:from\s+(?:boto3|azure|google\.cloud)\b|import\s+(?:boto3|azure|google\.cloud)\b|from\s+google\s+import\s+cloud\b)/;

  for (const f of tsFiles) {
    for (const spec of extractJsSpecifiers(fs.readFileSync(f, "utf8"))) {
      assert.equal(cloudJsRe.test(spec), false, `Forbidden cloud SDK import '${spec}' in ${f}`);
    }
  }
  for (const f of pyFiles) {
    const text = fs.readFileSync(f, "utf8");
    assert.equal(cloudPyRe.test(text), false, `Forbidden cloud SDK import in ${f}`);
  }
});

test("Architecture boundary: vertical slices never import sibling slice modules (static, dynamic, or nested paths)", () => {
  const sliceNames = fs
    .readdirSync(SLICES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  for (const sliceName of sliceNames) {
    const files = walkFiles(path.join(SLICES_DIR, sliceName), (n) => JS_TS_EXT_RE.test(n));
    for (const f of files) {
      const dir = path.dirname(f);
      for (const spec of extractJsSpecifiers(fs.readFileSync(f, "utf8"))) {
        if (!spec.startsWith(".")) {
          continue;
        }
        const resolved = path.resolve(dir, spec);
        for (const other of sliceNames) {
          if (other === sliceName) {
            continue;
          }
          const otherDir = path.resolve(SLICES_DIR, other);
          const insideOther = resolved === otherDir || resolved.startsWith(otherDir + path.sep);
          assert.equal(
            insideOther,
            false,
            `Slice '${sliceName}' (${path.relative(GLOBE_PACKAGE_ROOT, f)}) must not import sibling slice '${other}' via '${spec}'; use src/ports/*`,
          );
        }
      }
    }
  }
});

test("Architecture boundary: slices/map (/globe/embed) never touches teleop, embodiment port, WebSocket, cookies, or browser storage", () => {
  const mapFiles = walkFiles(path.join(SLICES_DIR, "map"), (n) => JS_TS_EXT_RE.test(n));
  assert.ok(mapFiles.length > 0);
  const forbiddenGlobalsRe = /\b(localStorage|sessionStorage|document\.cookie|indexedDB|cookieStore|WebSocket)\b/;
  const teleopDir = path.resolve(SLICES_DIR, "teleop");
  const embodimentPort = path.resolve(SRC_DIR, "ports", "embodiment-profile");

  for (const f of mapFiles) {
    const text = fs.readFileSync(f, "utf8");
    assert.equal(forbiddenGlobalsRe.test(text), false, `Forbidden browser storage/WS access in ${f}`);
    const dir = path.dirname(f);
    for (const spec of extractJsSpecifiers(text)) {
      if (!spec.startsWith(".")) {
        continue;
      }
      const resolvedNoExt = path.resolve(dir, spec).replace(/\.(js|ts|mjs|mts)$/, "");
      assert.equal(
        resolvedNoExt === teleopDir || resolvedNoExt.startsWith(teleopDir + path.sep),
        false,
        `slices/map must not import teleop via '${spec}'`,
      );
      assert.notEqual(resolvedNoExt, embodimentPort, `slices/map must not import embodiment-profile port via '${spec}'`);
    }
  }

  // Strictly verify /globe/embed client source AND compiled bundle exist and contain zero teleop/WS/storage references
  const forbiddenEmbedRefsRe =
    /\bslices\/teleop\b|\bteleop[-_]?cockpit\b|\bevaluateHardwareAuthGate\b|\bshouldSpacebarTriggerEstop\b|\bws:\/\/|\bwss:\/\//i;
  for (const embedFile of [
    path.join(SRC_DIR, "client", "globe-embed.ts"),
    path.join(SRC_DIR, "client", "globe-shared.ts"),
    path.join(GLOBE_PACKAGE_ROOT, "dist", "client", "globe-embed.js"),
  ]) {
    assert.equal(fs.existsSync(embedFile), true, `Required embed source/bundle missing: ${embedFile}`);
    const text = fs.readFileSync(embedFile, "utf8");
    assert.equal(forbiddenGlobalsRe.test(text), false, `Forbidden browser storage/WS access in ${embedFile}`);
    assert.equal(forbiddenEmbedRefsRe.test(text), false, `Forbidden teleop/WS reference in ${embedFile}`);
  }
});

test("Architecture boundary: loopback teleop bridge CLI enforces canonical loopback hosts and valid port range", () => {
  const pythonBin = process.platform === "win32" ? "python" : "python3";
  const serverScript = path.join(BRIDGE_DIR, "server.py");

  const nonLoopback = spawnSync(pythonBin, ["-B", serverScript, "--host", "0.0.0.0"], { encoding: "utf8" });
  assert.equal(nonLoopback.status, 2);
  assert.match(nonLoopback.stderr, /Refusing non-loopback bind host/);

  const badPort = spawnSync(pythonBin, ["-B", serverScript, "--host", "127.0.0.1", "--port", "99999"], { encoding: "utf8" });
  assert.equal(badPort.status, 2);
  assert.match(badPort.stderr, /Refusing out-of-range port/);

  // Valid case/IPv6 loopback forms pass host validation under --check-only (exiting 0, NOT 2).
  for (const validHost of ["LOCALHOST", "[::1]", "127.0.0.1"]) {
    const okHost = spawnSync(pythonBin, ["-B", serverScript, "--host", validHost, "--port", "8765", "--check-only"], {
      encoding: "utf8",
    });
    assert.equal(okHost.status, 0, `Expected exit 0 for valid loopback '${validHost}', got ${okHost.status}: ${okHost.stderr}`);
  }
});

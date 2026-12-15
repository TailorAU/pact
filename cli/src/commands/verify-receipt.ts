import { Command } from 'commander';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

export const EXPECTED_RECEIPT_VERSION = 'pact-physics-receipt/v1';
export const EXPECTED_EVALUATOR = 'deterministic-bigint-interval-mirror-of-lean4-theorem';

const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_A = P256_P - 3n;
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const STRICT_BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const VALID_VERDICTS: ReadonlySet<string> = new Set([
  'PROVED',
  'REJECTED',
  'no_impact_confirmed',
  'impact_identified',
  'unconfirmed',
]);

export interface VerifyReceiptOptions {
  readonly jwks: unknown;
  readonly manifest?: unknown;
}

export interface VerifyReceiptOutcome {
  readonly verified: boolean;
  readonly inputKind: 'full-response' | 'standalone-receipt';
  readonly verdict?: string;
  readonly signingKeyId?: string;
  readonly keyTrustMode?: string;
  readonly leanVersion?: string;
  readonly oleanManifestDigest?: string;
  readonly sourceBundleDigest?: string;
  readonly checks: {
    readonly evaluatorExact: boolean;
    readonly executionNotAuthorised: boolean;
    readonly p256OnCurve: boolean;
    readonly es256Signature: boolean;
    readonly outputDigest: 'verified' | 'failed' | 'skipped-standalone';
    readonly manifestParity: 'verified' | 'failed' | 'skipped';
  };
  readonly errors: readonly string[];
}

export function canonicalizeJsonRfc8785(value: unknown): string {
  const ancestors = new Set<object>();

  function serialize(node: unknown): string | undefined {
    if (node === undefined) return undefined;
    if (node === null) return 'null';
    const t = typeof node;
    if (t === 'boolean') return node ? 'true' : 'false';
    if (t === 'number') {
      if (!Number.isFinite(node)) {
        throw new TypeError('RFC 8785 JCS forbids non-finite numbers');
      }
      return Object.is(node, -0) ? '0' : JSON.stringify(node);
    }
    if (t === 'string') return JSON.stringify(node);
    if (t === 'bigint' || t === 'symbol' || t === 'function') {
      throw new TypeError(`RFC 8785 JCS cannot serialize type '${t}'`);
    }

    const obj = node as object;
    if (ancestors.has(obj)) {
      throw new TypeError('RFC 8785 JCS forbids circular references');
    }
    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        const items: string[] = [];
        for (let i = 0; i < obj.length; i += 1) {
          const el = serialize(obj[i]);
          items.push(el === undefined ? 'null' : el);
        }
        return `[${items.join(',')}]`;
      }
      const proto = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError('RFC 8785 JCS only accepts plain JSON objects');
      }
      const rec = obj as Record<string, unknown>;
      const keys = Object.keys(rec).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const parts: string[] = [];
      for (const k of keys) {
        const v = serialize(rec[k]);
        if (v !== undefined) {
          parts.push(`${JSON.stringify(k)}:${v}`);
        }
      }
      return `{${parts.join(',')}}`;
    } finally {
      ancestors.delete(obj);
    }
  }

  const root = serialize(value);
  if (root === undefined) {
    throw new TypeError('RFC 8785 JCS cannot serialize root undefined');
  }
  return root;
}

export function sha256JcsDigest(value: unknown): string {
  const canonical = canonicalizeJsonRfc8785(value);
  const hex = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

function decodeStrictBase64Url(encoded: string): Buffer | null {
  if (typeof encoded !== 'string' || encoded.length === 0 || !STRICT_BASE64URL_RE.test(encoded)) {
    return null;
  }
  if (encoded.length % 4 === 1) {
    return null;
  }
  const buf = Buffer.from(encoded, 'base64url');
  if (buf.toString('base64url') !== encoded) {
    return null;
  }
  return buf;
}

function bytesToBigInt(buf: Uint8Array): bigint {
  let acc = 0n;
  for (const byte of buf) {
    acc = (acc << 8n) | BigInt(byte);
  }
  return acc;
}

function modP256(val: bigint): bigint {
  const r = val % P256_P;
  return r >= 0n ? r : r + P256_P;
}

export function isOnNistP256Curve(xBytes: Uint8Array, yBytes: Uint8Array): boolean {
  if (xBytes.byteLength !== 32 || yBytes.byteLength !== 32) {
    return false;
  }
  const x = bytesToBigInt(xBytes);
  const y = bytesToBigInt(yBytes);
  if (x >= P256_P || y >= P256_P) {
    return false;
  }
  const lhs = modP256(y * y);
  const x2 = modP256(x * x);
  const x3 = modP256(x2 * x);
  const rhs = modP256(x3 + modP256(P256_A * x) + P256_B);
  return lhs === rhs;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function verifyPhysicsReceiptPayload(
  inputJson: unknown,
  opts: VerifyReceiptOptions,
): VerifyReceiptOutcome {
  const errors: string[] = [];

  if (!isPlainRecord(inputJson)) {
    return {
      verified: false,
      inputKind: 'standalone-receipt',
      checks: {
        evaluatorExact: false,
        executionNotAuthorised: false,
        p256OnCurve: false,
        es256Signature: false,
        outputDigest: 'failed',
        manifestParity: opts.manifest !== undefined ? 'failed' : 'skipped',
      },
      errors: ['Input JSON must be a plain object (either a proofReceipt or a full verify/seam-proof response)'],
    };
  }

  let inputKind: 'full-response' | 'standalone-receipt';
  let receipt: Record<string, unknown>;
  let fullResponseBody: Record<string, unknown> | null = null;

  if (Object.hasOwn(inputJson, 'proofReceipt')) {
    inputKind = 'full-response';
    if (!isPlainRecord(inputJson['proofReceipt'])) {
      return {
        verified: false,
        inputKind,
        checks: {
          evaluatorExact: false,
          executionNotAuthorised: false,
          p256OnCurve: false,
          es256Signature: false,
          outputDigest: 'failed',
          manifestParity: opts.manifest !== undefined ? 'failed' : 'skipped',
        },
        errors: ['Response proofReceipt field is missing or not a plain JSON object'],
      };
    }
    receipt = inputJson['proofReceipt'];
    fullResponseBody = {};
    for (const [k, v] of Object.entries(inputJson)) {
      if (k !== 'proofReceipt') {
        fullResponseBody[k] = v;
      }
    }
  } else {
    inputKind = 'standalone-receipt';
    receipt = inputJson;
  }

  if (receipt['receiptVersion'] !== EXPECTED_RECEIPT_VERSION) {
    errors.push(`Unsupported receiptVersion '${String(receipt['receiptVersion'])}'; expected '${EXPECTED_RECEIPT_VERSION}'`);
  }

  const evaluatorExact = receipt['evaluator'] === EXPECTED_EVALUATOR;
  if (!evaluatorExact) {
    errors.push(`Invalid evaluator '${String(receipt['evaluator'])}'; expected '${EXPECTED_EVALUATOR}'`);
  }

  const executionNotAuthorised = receipt['executionAuthorised'] === false;
  if (!executionNotAuthorised) {
    errors.push('Safety boundary violation: executionAuthorised MUST be strictly false');
  }
  if (receipt['statutorySignOffRequired'] !== true) {
    errors.push('Safety boundary violation: statutorySignOffRequired MUST be strictly true');
  }
  if (receipt['alg'] !== 'ES256') {
    errors.push(`Unsupported signature alg '${String(receipt['alg'])}'; expected 'ES256'`);
  }

  const verdict = typeof receipt['verdict'] === 'string' ? receipt['verdict'] : undefined;
  if (!verdict || !VALID_VERDICTS.has(verdict)) {
    errors.push(`Invalid verdict '${String(receipt['verdict'])}'`);
  }

  const leanVersion = typeof receipt['leanVersion'] === 'string' ? receipt['leanVersion'] : undefined;
  if (!leanVersion) {
    errors.push('Missing leanVersion');
  }
  const oleanManifestDigest =
    typeof receipt['oleanManifestDigest'] === 'string' ? receipt['oleanManifestDigest'] : undefined;
  if (!oleanManifestDigest || !SHA256_DIGEST_RE.test(oleanManifestDigest)) {
    errors.push('Invalid or missing oleanManifestDigest');
  }
  const sourceBundleDigest =
    typeof receipt['sourceBundleDigest'] === 'string' ? receipt['sourceBundleDigest'] : undefined;
  if (!sourceBundleDigest || !SHA256_DIGEST_RE.test(sourceBundleDigest)) {
    errors.push('Invalid or missing sourceBundleDigest');
  }
  if (typeof receipt['inputDigest'] !== 'string' || !SHA256_DIGEST_RE.test(receipt['inputDigest'])) {
    errors.push('Invalid or missing inputDigest');
  }
  if (typeof receipt['outputDigest'] !== 'string' || !SHA256_DIGEST_RE.test(receipt['outputDigest'])) {
    errors.push('Invalid or missing outputDigest');
  }
  if (!Array.isArray(receipt['theoremIds']) || receipt['theoremIds'].some((t) => typeof t !== 'string')) {
    errors.push('theoremIds must be an array of strings');
  }
  const signingKeyId = typeof receipt['signingKeyId'] === 'string' ? receipt['signingKeyId'] : undefined;
  if (!signingKeyId) {
    errors.push('Missing signingKeyId');
  }
  const keyTrustMode = typeof receipt['keyTrustMode'] === 'string' ? receipt['keyTrustMode'] : undefined;

  // Full-response outputDigest parity
  let outputDigestStatus: 'verified' | 'failed' | 'skipped-standalone' = 'skipped-standalone';
  if (fullResponseBody !== null) {
    try {
      const computedOutputDigest = sha256JcsDigest(fullResponseBody);
      if (receipt['outputDigest'] === computedOutputDigest) {
        outputDigestStatus = 'verified';
      } else {
        outputDigestStatus = 'failed';
        errors.push(
          `outputDigest mismatch: receipt=${String(receipt['outputDigest'])}, computed=${computedOutputDigest}`,
        );
      }
    } catch (err) {
      outputDigestStatus = 'failed';
      errors.push(`Failed to canonicalize full response body: ${(err as Error).message}`);
    }
  }

  // Optional Lean .olean manifest parity
  let manifestParity: 'verified' | 'failed' | 'skipped' = 'skipped';
  if (opts.manifest !== undefined) {
    if (!isPlainRecord(opts.manifest)) {
      manifestParity = 'failed';
      errors.push('Manifest JSON must be a plain object');
    } else {
      const expectedManifestDigest = sha256JcsDigest(opts.manifest);
      const expectedSourceDigest = opts.manifest['sourceBundleDigest'];
      const expectedLeanVersion = opts.manifest['leanVersion'];
      const manifestErrors: string[] = [];
      if (oleanManifestDigest !== expectedManifestDigest) {
        manifestErrors.push(
          `oleanManifestDigest mismatch: receipt=${String(oleanManifestDigest)}, manifest=${expectedManifestDigest}`,
        );
      }
      if (sourceBundleDigest !== expectedSourceDigest) {
        manifestErrors.push(
          `sourceBundleDigest mismatch: receipt=${String(sourceBundleDigest)}, manifest=${String(expectedSourceDigest)}`,
        );
      }
      if (leanVersion !== expectedLeanVersion) {
        manifestErrors.push(
          `leanVersion mismatch: receipt=${String(leanVersion)}, manifest=${String(expectedLeanVersion)}`,
        );
      }
      if (manifestErrors.length > 0) {
        manifestParity = 'failed';
        errors.push(...manifestErrors);
      } else {
        manifestParity = 'verified';
      }
    }
  }

  // Strict 64-byte IEEE P1363 ES256 signature decode + scalar range check
  const rawSig = typeof receipt['signature'] === 'string' ? receipt['signature'] : '';
  const sigBuf = decodeStrictBase64Url(rawSig);
  let sigFormatOk = false;
  if (!sigBuf || sigBuf.byteLength !== 64) {
    errors.push('signature must be strict unpadded base64url encoding a 64-byte IEEE P1363 ES256 signature');
  } else {
    const r = bytesToBigInt(sigBuf.subarray(0, 32));
    const s = bytesToBigInt(sigBuf.subarray(32, 64));
    if (r <= 0n || r >= P256_N || s <= 0n || s >= P256_N) {
      errors.push('ES256 signature scalars (r, s) out of NIST P-256 order range [1, n-1]');
    } else {
      sigFormatOk = true;
    }
  }

  // JWKS resolution + NIST P-256 on-curve validation + ES256 verification
  let p256OnCurve = false;
  let es256Signature = false;

  if (!isPlainRecord(opts.jwks) || !Array.isArray(opts.jwks['keys'])) {
    errors.push('JWKS must be a JSON object with a keys array');
  } else {
    const keys = opts.jwks['keys'] as unknown[];
    let matched: Record<string, unknown> | null = null;
    for (const k of keys) {
      if (isPlainRecord(k) && signingKeyId && k['kid'] === signingKeyId) {
        matched = k;
        break;
      }
    }
    if (!matched) {
      errors.push(`Signing key '${String(signingKeyId ?? '')}' not found in JWKS`);
    } else if (matched['kty'] !== 'EC' || matched['crv'] !== 'P-256') {
      errors.push('Matched JWK must have kty=EC and crv=P-256');
    } else if (matched['use'] !== undefined && matched['use'] !== 'sig') {
      errors.push(`Matched JWK has disallowed use '${String(matched['use'])}'`);
    } else if (matched['alg'] !== undefined && matched['alg'] !== 'ES256') {
      errors.push(`Matched JWK has disallowed alg '${String(matched['alg'])}'`);
    } else {
      const xBuf = typeof matched['x'] === 'string' ? decodeStrictBase64Url(matched['x']) : null;
      const yBuf = typeof matched['y'] === 'string' ? decodeStrictBase64Url(matched['y']) : null;
      if (!xBuf || !yBuf || !isOnNistP256Curve(xBuf, yBuf)) {
        errors.push('Matched JWK public key point (x, y) failed NIST P-256 on-curve check');
      } else {
        p256OnCurve = true;
        if (sigFormatOk && sigBuf) {
          try {
            const pubKey = crypto.createPublicKey({
              key: {
                kty: 'EC',
                crv: 'P-256',
                x: matched['x'] as string,
                y: matched['y'] as string,
              },
              format: 'jwk',
            });
            const unsignedBody: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(receipt)) {
              if (k !== 'signature') {
                unsignedBody[k] = v;
              }
            }
            const canonicalBytes = Buffer.from(canonicalizeJsonRfc8785(unsignedBody), 'utf8');
            es256Signature = crypto.verify(
              'sha256',
              canonicalBytes,
              { key: pubKey, dsaEncoding: 'ieee-p1363' },
              sigBuf,
            );
            if (!es256Signature) {
              errors.push('ES256 cryptographic signature verification FAILED');
            }
          } catch (err) {
            errors.push(`ES256 verification error: ${(err as Error).message}`);
          }
        }
      }
    }
  }

  return {
    verified: errors.length === 0,
    inputKind,
    ...(verdict ? { verdict } : {}),
    ...(signingKeyId ? { signingKeyId } : {}),
    ...(keyTrustMode ? { keyTrustMode } : {}),
    ...(leanVersion ? { leanVersion } : {}),
    ...(oleanManifestDigest ? { oleanManifestDigest } : {}),
    ...(sourceBundleDigest ? { sourceBundleDigest } : {}),
    checks: {
      evaluatorExact,
      executionNotAuthorised,
      p256OnCurve,
      es256Signature,
      outputDigest: outputDigestStatus,
      manifestParity,
    },
    errors,
  };
}

async function loadJsonFromPathOrUrl(source: string): Promise<unknown> {
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, {
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch '${source}': HTTP ${res.status}`);
    }
    return (await res.json()) as unknown;
  }
  const text = readFileSync(source, 'utf8');
  return JSON.parse(text) as unknown;
}

export function registerVerifyReceiptCommand(program: Command): void {
  program
    .command('verify-receipt <file>')
    .description(
      'Cryptographically verify a PACT Globe Physics ProofReceipt (or full /api/globe/physics/verify or /seam-proof HTTP response) using ES256 (NIST P-256 IEEE P1363) over RFC 8785 JCS and optional Lean 4 .olean manifest digest binding.',
    )
    .option('--jwks <path-or-url>', 'Path or HTTP(S) URL to the physics JWKS document (/api/globe/physics/jwks)')
    .option('--manifest <file>', 'Path to globe/proofs/olean-manifest.json to enforce Lean 4 manifest digest parity')
    .option('--json', 'Output structured JSON result')
    .action(async (file: string, opts: { jwks?: string; manifest?: string; json?: boolean }) => {
      try {
        if (!opts.jwks) {
          throw new Error('--jwks <path-or-url> is required for fail-closed ES256 signature verification');
        }
        const inputJson = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        const jwksJson = await loadJsonFromPathOrUrl(opts.jwks);
        const manifestJson = opts.manifest ? (JSON.parse(readFileSync(opts.manifest, 'utf8')) as unknown) : undefined;

        const outcome = verifyPhysicsReceiptPayload(inputJson, {
          jwks: jwksJson,
          ...(manifestJson !== undefined ? { manifest: manifestJson } : {}),
        });

        if (opts.json) {
          console.log(JSON.stringify(outcome, null, 2));
        } else if (outcome.verified) {
          console.log(`✓ verified (${outcome.inputKind}, verdict=${outcome.verdict ?? 'unknown'})`);
          console.log(`  signingKeyId: ${outcome.signingKeyId} (${outcome.keyTrustMode ?? 'unknown'})`);
          console.log(`  leanVersion: ${outcome.leanVersion}`);
          console.log(`  oleanManifestDigest: ${outcome.oleanManifestDigest}`);
          console.log(`  sourceBundleDigest: ${outcome.sourceBundleDigest}`);
          console.log(`  outputDigest: ${outcome.checks.outputDigest} | manifestParity: ${outcome.checks.manifestParity}`);
        } else {
          console.log(`✗ rejected (${outcome.errors.length} error${outcome.errors.length === 1 ? '' : 's'})`);
          for (const err of outcome.errors) {
            console.log(`  - ${err}`);
          }
        }
        process.exit(outcome.verified ? 0 : 1);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (opts.json) {
          console.log(JSON.stringify({ verified: false, errors: [msg] }, null, 2));
        } else {
          console.error(`Error: ${msg}`);
        }
        process.exit(1);
      }
    });
}

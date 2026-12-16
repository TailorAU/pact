/**
 * Runnable in-process HTTP stand-in server implementing all 9 endpoints of
 * PACT v2.3 Seam Exchange (pact.seam-exchange/v0.1).
 *
 * Zero external dependencies (Node.js 24+ node:http + node:crypto).
 * Performs fail-closed Australian residency validation BEFORE binding any socket.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PactRefusalError, SeamExchangeEngine } from './seam-verifier.mjs';

const MAX_BODY_BYTES = 262_144; // 256 KiB ceiling for Seam envelopes

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body, 'utf8'),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new PactRefusalError('envelope_malformed', 400, 'Request payload exceeds 256 KiB limit.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new PactRefusalError('envelope_malformed', 400, 'Request body is not valid JSON.'));
      }
    });
    req.on('error', () => {
      reject(new PactRefusalError('envelope_malformed', 400, 'Failed to read request body.'));
    });
  });
}

/**
 * Create an in-process PACT v2.3 Seam Exchange HTTP stand-in server.
 * Throws PactRefusalError('pact_residency_invalid') synchronously if configured outside accepted AU regions.
 *
 * @param {{
 *   configured?: boolean,
 *   endpoint?: string,
 *   countryCode?: string,
 *   region?: string,
 *   keys?: Array<Record<string, unknown>>,
 *   nowFn?: () => number,
 * }} options
 */
export function createSeamStandInServer(options = {}) {
  // Constructing SeamExchangeEngine runs validateResidency() immediately (fail-closed before socket creation).
  const engine = new SeamExchangeEngine(options);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && pathname === '/.well-known/pact.json') {
        return sendJson(res, 200, engine.getWellKnownProfile());
      }
      if (method === 'GET' && pathname === '/.well-known/pact-seam-jwks.json') {
        return sendJson(res, 200, engine.getJwks());
      }

      if (method === 'POST' && pathname === '/api/pact/v2.3/seams/propose') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, engine.handlePropose(body));
      }

      let match;
      if (method === 'POST' && (match = /^\/api\/pact\/v2\.3\/seams\/([^/]+)\/approve$/.exec(pathname))) {
        const body = await readJsonBody(req);
        return sendJson(res, 200, engine.handleApprove(decodeURIComponent(match[1]), body));
      }

      if (method === 'POST' && (match = /^\/api\/pact\/v2\.3\/seams\/([^/]+)\/revoke$/.exec(pathname))) {
        const body = await readJsonBody(req);
        return sendJson(res, 200, engine.handleRevoke(decodeURIComponent(match[1]), body));
      }

      if (method === 'POST' && (match = /^\/api\/pact\/v2\.3\/seams\/([^/]+)\/queries$/.exec(pathname))) {
        const body = await readJsonBody(req);
        return sendJson(res, 201, engine.handleQuery(decodeURIComponent(match[1]), body));
      }

      if (
        method === 'POST'
        && (match = /^\/api\/pact\/v2\.3\/seams\/([^/]+)\/queries\/([^/]+)\/extract-release$/.exec(pathname))
      ) {
        const body = await readJsonBody(req);
        return sendJson(
          res,
          200,
          engine.handleExtractRelease(decodeURIComponent(match[1]), decodeURIComponent(match[2]), body),
        );
      }

      if (
        method === 'POST'
        && (match = /^\/api\/pact\/v2\.3\/seams\/([^/]+)\/queries\/([^/]+)\/gap-receipt$/.exec(pathname))
      ) {
        const body = await readJsonBody(req);
        return sendJson(
          res,
          200,
          engine.handleGapReceipt(decodeURIComponent(match[1]), decodeURIComponent(match[2]), body),
        );
      }

      if (
        method === 'POST'
        && (match = /^\/api\/pact\/v2\.3\/seams\/([^/]+)\/queries\/([^/]+)\/variation-opened$/.exec(pathname))
      ) {
        const body = await readJsonBody(req);
        return sendJson(
          res,
          200,
          engine.handleVariationOpened(decodeURIComponent(match[1]), decodeURIComponent(match[2]), body),
        );
      }

      return sendJson(res, 404, {
        errors: [
          {
            code: 'endpoint.not_found',
            description: `Route ${method} ${pathname} is not defined by pact.seam-exchange/v0.1.`,
          },
        ],
      });
    } catch (err) {
      if (err instanceof PactRefusalError) {
        return sendJson(res, err.httpStatus, err.toErrorResponse());
      }
      return sendJson(res, 500, {
        errors: [
          {
            code: 'internal.error',
            description: 'Unexpected internal error.',
          },
        ],
      });
    }
  });

  let baseUrl = null;

  return {
    server,
    engine,
    get baseUrl() {
      return baseUrl;
    },
    start(host = '127.0.0.1', port = 0) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address();
          const boundPort = typeof addr === 'object' && addr ? addr.port : port;
          baseUrl = `http://${host}:${boundPort}`;
          resolve(baseUrl);
        });
      });
    },
    stop() {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

// Direct CLI execution for local manual testing.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const testKeysPath = path.join(dir, 'test-keys.json');
  const keysDoc = JSON.parse(fs.readFileSync(testKeysPath, 'utf8'));
  const host = process.env.PACT_SEAM_HOST || '127.0.0.1';
  const port = Number.parseInt(process.env.PACT_SEAM_PORT || '8787', 10);
  const endpoint = process.env.PACT_SEAM_ENDPOINT || `http://${host}:${port}`;
  const region = process.env.PACT_SEAM_REGION || 'australiaeast';
  const countryCode = process.env.PACT_SEAM_COUNTRY || 'AU';

  const standin = createSeamStandInServer({
    endpoint,
    region,
    countryCode,
    keys: keysDoc.keys,
  });

  standin.start(host, port).then((url) => {
    console.log(`PACT v2.3 Seam Exchange stand-in listening on ${url} (region=${region}, country=${countryCode})`);
  });
}

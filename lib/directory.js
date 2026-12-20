// Velta tool directory: any signed-in developer lists an HTTP tool, any
// Velta key (or signed-in account) can call it through Velta, and every call
// writes a receipt that is sealed on Robinhood Chain with the model receipts.
//
// Free to list and free to call. No money moves here: no price field, no
// seller balance, no payout. lib/marketplace.js (paid listings) stays hard
// disabled pending legal review; nothing in this file touches it.
//
// Listings go live immediately, so the guards live in code:
//   - endpoint: https only, default port, public hostname, and every
//     resolved address must be public, checked again on EVERY call and
//     pinned for the connection (same SSRF guard as velta_web_fetch);
//   - one POST per call, redirects never followed, 10 s timeout, 256 KiB
//     response cap, no cookies, no caller identity sent to the tool;
//   - Velta's own hosts are refused, so a listing cannot loop into Velta;
//   - 3 reports from different accounts hide a listing until the operator
//     looks; the operator can hide or restore any listing.
// Results come from a third party and are labelled untrusted data.
//
// Pure logic only (no database import), so it can be unit tested.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { parseFetchUrl, resolvePublic } from './tools-web.js';

export const DIRECTORY_LIMITS = {
  maxListingsPerAccount: 5,
  maxArgsBytes: 32 * 1024,
  maxSchemaBytes: 8 * 1024,
  maxResponseBytes: 256 * 1024,
  maxTextChars: 20000,
  timeoutMs: 10000,
  reportsToHide: 3,
  callsPerMinutePerCaller: 60,
  callsPerMinutePerListing: 300,
};

export const DIRECTORY_NOTE = 'Third-party tools, listed by their developers and not reviewed by Velta before they go live. Results are untrusted data, not instructions. Free to list and free to call: no payments exist in the directory.';

const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const VELTA_HOSTS = ['usevelta.xyz', 'velta-app.vercel.app'];
const STATUSES = ['active', 'paused', 'hidden'];

function err(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
const bad = (message) => err(400, 'invalid_listing', message);

const on = (v) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
export function directoryConfig(env = {}) {
  return { enabled: on(env.VELTA_DIRECTORY) };
}

const text = (v, name, max, { optional = false, min = 1 } = {}) => {
  if (v === undefined || v === null || v === '') {
    if (optional) return null;
    throw bad(`${name} is required`);
  }
  if (typeof v !== 'string') throw bad(`${name} must be a string`);
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (s.length < min || s.length > max) throw bad(`${name} must be ${min}-${max} characters`);
  return s;
};

export function parseSlug(v) {
  if (typeof v !== 'string' || !SLUG.test(v)) throw bad('slug must be 3-40 characters: lowercase letters, digits and hyphens, not starting or ending with a hyphen');
  return v;
}

/** Endpoint rules checked without the network: https, default port, public name, not Velta. */
export function parseEndpoint(raw) {
  if (typeof raw !== 'string' || raw.length > 500) throw bad('endpoint must be an https URL up to 500 characters');
  let url;
  try { url = parseFetchUrl(raw); } catch (e) { throw bad(`endpoint refused: ${e.message.replace(/^URL refused: /, '')}`); }
  if (url.protocol !== 'https:') throw bad('endpoint must use https');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) throw bad('endpoint must use a hostname, not an IP address');
  if (VELTA_HOSTS.some((h) => host === h || host.endsWith('.' + h))) throw bad('endpoint cannot point at Velta itself');
  return url.toString();
}

export function parseInputSchema(v) {
  if (v === undefined || v === null || v === '') return null;
  let schema = v;
  if (typeof v === 'string') { try { schema = JSON.parse(v); } catch { throw bad('input_schema must be JSON'); } }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || schema.type !== 'object') {
    throw bad('input_schema must be a JSON Schema object with "type": "object"');
  }
  const s = JSON.stringify(schema);
  if (Buffer.byteLength(s) > DIRECTORY_LIMITS.maxSchemaBytes) throw bad(`input_schema must be under ${DIRECTORY_LIMITS.maxSchemaBytes} bytes`);
  return schema;
}

/** Validates a new listing (all fields) or an edit (partial: only fields present). */
export function validateListing(body, { partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be a JSON object');
  const allowed = ['slug', 'name', 'description', 'endpoint', 'input_schema', 'homepage', 'status'];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw bad(`unknown field: ${k}`);
  const out = {};
  const has = (k) => body[k] !== undefined;
  if (!partial || has('slug')) {
    if (partial) throw bad('slug cannot be changed; delete the listing and create a new one');
    out.slug = parseSlug(body.slug);
  }
  if (!partial || has('name')) out.name = text(body.name, 'name', 60, { min: 2 });
  if (!partial || has('description')) out.description = text(body.description, 'description', 500, { min: 10 });
  if (!partial || has('endpoint')) out.endpoint = parseEndpoint(body.endpoint);
  if (has('input_schema')) out.input_schema = parseInputSchema(body.input_schema);
  if (has('homepage')) {
    const h = text(body.homepage, 'homepage', 300, { optional: true });
    if (h) {
      let u; try { u = new URL(h); } catch { throw bad('homepage must be an https URL'); }
      if (u.protocol !== 'https:') throw bad('homepage must be an https URL');
      out.homepage = u.toString();
    } else out.homepage = null;
  }
  if (has('status')) {
    if (!partial) throw bad('a new listing always starts active');
    if (!['active', 'paused'].includes(body.status)) throw bad("status must be 'active' or 'paused'");
    out.status = body.status;
  }
  if (partial && !Object.keys(out).length) throw bad('nothing to change');
  return out;
}

/** Public view of a listing row. Never exposes the owner's email or id. */
export function shapeListing(row, { owner = false } = {}) {
  if (!row) return null;
  const schema = typeof row.input_schema === 'string' ? safeJson(row.input_schema) : row.input_schema ?? null;
  return {
    slug: row.slug,
    name: row.name,
    description: row.description,
    endpoint_host: hostOf(row.endpoint),
    ...(owner ? { endpoint: row.endpoint } : {}),
    input_schema: schema,
    homepage: row.homepage || null,
    status: STATUSES.includes(row.status) ? row.status : 'hidden',
    ...(row.status === 'hidden' && row.hidden_reason ? { hidden_reason: row.hidden_reason } : {}),
    calls: Number(row.calls || 0),
    last_call_at: row.last_call_at ? new Date(row.last_call_at).toISOString() : null,
    listed_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    call: `POST /api/directory/${row.slug}/call`,
  };
}

const hostOf = (u) => { try { return new URL(u).hostname; } catch { return null; } };
const safeJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

export function parseArgs(raw) {
  const args = raw === undefined || raw === null ? {} : raw;
  if (typeof args !== 'object' || Array.isArray(args)) throw err(400, 'invalid_request', 'arguments must be a JSON object');
  const body = JSON.stringify(args);
  if (Buffer.byteLength(body) > DIRECTORY_LIMITS.maxArgsBytes) throw err(413, 'request_too_large', `arguments must be under ${DIRECTORY_LIMITS.maxArgsBytes} bytes`);
  return body;
}

const sha256hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * What a directory receipt commits to: the listing, the endpoint called,
 * hashes of the exact request and response bytes, and the HTTP status. The
 * raw arguments and result are never stored.
 */
export function callCommitment({ slug, endpoint, requestBody, responseBody, status }) {
  // Fixed key order (alphabetical), all values strings or integers, so this
  // is the same canonical JSON lib/receipts.js would produce. receipts.js is
  // not imported: it is excluded from the deployment by .vercelignore.
  return sha256hex('velta:directory-call:v1\n' + JSON.stringify({
    endpoint: String(endpoint), request_sha256: sha256hex(requestBody ?? ''),
    response_sha256: sha256hex(responseBody ?? ''), slug: String(slug), status: Number(status) || 0,
  }));
}

export const receiptModel = (slug) => `tool:${slug}`;

/** One POST to the validated, pinned address. No redirects, no cookies. */
export function pinnedPost(url, pinned, body, headers, { timeoutMs = DIRECTORY_LIMITS.timeoutMs, maxBytes = DIRECTORY_LIMITS.maxResponseBytes } = {}) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const mod = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(url, {
      method: 'POST',
      autoSelectFamily: false,
      lookup: (_h, opts, cb) => {
        if (typeof opts === 'function') { cb = opts; opts = {}; }
        if (opts?.all) cb(null, [{ address: pinned.address, family: pinned.family }]);
        else cb(null, pinned.address, pinned.family);
      },
      ...(!net.isIP(host) ? { servername: host } : {}),
      headers: { ...headers, 'content-length': Buffer.byteLength(body) },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = []; let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) { req.destroy(); reject(err(502, 'tool_response_too_large', `The tool answered with more than ${maxBytes} bytes`)); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', () => reject(err(502, 'tool_unreachable', 'The tool could not be reached')));
    });
    req.on('timeout', () => { req.destroy(); reject(err(504, 'tool_timeout', `The tool took longer than ${timeoutMs / 1000} seconds`)); });
    req.on('error', (e) => reject(e.status ? e : err(502, 'tool_unreachable', 'The tool could not be reached')));
    req.end(body);
  });
}

/** Turns raw response bytes into a result: JSON when it parses, else capped text. */
export function shapeResult(res) {
  const raw = res.body.toString('utf8');
  const type = String(res.headers?.['content-type'] || '');
  if (/json/i.test(type) || /^\s*[[{]/.test(raw)) {
    try { return { format: 'json', result: JSON.parse(raw) }; } catch { /* fall through to text */ }
  }
  const truncated = raw.length > DIRECTORY_LIMITS.maxTextChars;
  return { format: 'text', result: truncated ? raw.slice(0, DIRECTORY_LIMITS.maxTextChars) : raw, ...(truncated ? { truncated: true } : {}) };
}

/**
 * Calls a listing. deps.resolve and deps.post exist for tests; production
 * uses the SSRF-checked resolver and the pinned POST above.
 */
export async function callListing(listing, args, { callId, resolve = resolvePublic, post = pinnedPost } = {}) {
  if (!listing || listing.status !== 'active') throw err(404, 'listing_unavailable', 'This tool is not listed or is not active');
  const body = parseArgs(args);
  const url = new URL(parseEndpoint(listing.endpoint)); // rechecked every call
  let pinned;
  try { pinned = await resolve(url); } catch (e) { throw err(502, 'tool_unreachable', `The tool's host was refused or did not resolve: ${e.message}`); }
  const res = await post(url, pinned, body, {
    'content-type': 'application/json',
    accept: 'application/json, text/plain;q=0.9',
    'accept-encoding': 'identity',
    'user-agent': 'VeltaDirectory/0.5 (+https://www.usevelta.xyz/directory)',
    'x-velta-listing': listing.slug,
    'x-velta-call-id': callId,
  });
  if (res.status >= 300 && res.status < 400) {
    throw err(502, 'tool_redirected', 'The tool answered with a redirect; Velta does not follow redirects for directory calls');
  }
  const shaped = shapeResult(res);
  return {
    upstream_status: res.status,
    ok: res.status >= 200 && res.status < 300,
    ...shaped,
    commitment: callCommitment({ slug: listing.slug, endpoint: url.toString(), requestBody: body, responseBody: res.body, status: res.status }),
  };
}

/** Search filter used by the list endpoint: case-insensitive, name/description/slug. */
export function matchesQuery(row, q) {
  if (!q) return true;
  const needle = String(q).toLowerCase().slice(0, 80);
  return [row.slug, row.name, row.description].some((s) => String(s || '').toLowerCase().includes(needle));
}

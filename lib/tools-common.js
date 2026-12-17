// Shared plumbing for Velta's public, read-only tools.
//
// Nothing in the tools-* modules can move money, sign anything, store a
// prompt, or call a model. Completions stay in lib/core.js behind account auth,
// list, the allowlist and the kill switch; payments stay hard-disabled there.
import { policyErr } from './policy.js';

export const toolErr = policyErr;
export const bad = (message) => policyErr(400, 'invalid_request', message);
export const upstreamErr = (what) => policyErr(502, 'upstream_unavailable', `${what} is temporarily unavailable`);
// A provider 429 is a stop, not a retry cue: surface it as-is and make no
// further request to that provider for this call. Nothing here retries.
export const upstreamRateLimited = (what) => policyErr(502, 'upstream_rate_limited', `${what} rate-limited this request (HTTP 429). No retry was attempted; try again later.`);

/** Strict object check: known fields only, so typos fail loudly. */
export function strictObject(value, fields, what = 'arguments') {
  if (value === undefined || value === null) value = {};
  if (typeof value !== 'object' || Array.isArray(value)) throw bad(`${what} must be a JSON object`);
  for (const k of Object.keys(value)) {
    if (!fields.includes(k)) throw bad(`Unknown field "${k}". Allowed: ${fields.join(', ')}`);
  }
  return value;
}

export function strArg(value, name, { min = 1, max = 200, optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined;
    throw bad(`${name} is required`);
  }
  if (typeof value !== 'string') throw bad(`${name} must be a string`);
  const v = value.trim();
  if (v.length < min || v.length > max) throw bad(`${name} must be ${min} to ${max} characters`);
  return v;
}

export function intArg(value, name, { min, max, fallback } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw bad(`${name} must be an integer from ${min} to ${max}`);
  return n;
}

export function enumArg(value, name, allowed, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!allowed.includes(value)) throw bad(`${name} must be one of: ${allowed.join(', ')}`);
  return value;
}

export function boolArg(value, name, fallback = undefined) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  throw bad(`${name} must be a boolean`);
}

/**
 * Basic fixed-window limiter, in memory, per server instance. That is a
 * deliberate floor, not a distributed quota: on serverless each warm
 * instance counts separately, so the real ceiling is higher. It still stops
 * one client hammering an instance and keeps upstream public RPCs usable.
 */
export function createRateLimiter({ maxKeys = 10000, now = () => Date.now() } = {}) {
  const buckets = new Map();
  return function limit(key, { limit: max, windowMs = 60000 }) {
    const t = now();
    const windowStart = Math.floor(t / windowMs) * windowMs;
    const id = `${key}|${windowMs}|${windowStart}`;
    if (buckets.size >= maxKeys && !buckets.has(id)) {
      for (const [k, v] of buckets) if (v.until <= t) buckets.delete(k);
      // Still full means we are being flooded with distinct keys; refuse new
      // ones rather than growing without bound.
      if (buckets.size >= maxKeys) {
        const e = policyErr(429, 'rate_limited', 'Too many requests, try again shortly');
        e.retryAfter = Math.ceil(windowMs / 1000);
        throw e;
      }
    }
    const entry = buckets.get(id) || { count: 0, until: windowStart + windowMs };
    entry.count += 1;
    buckets.set(id, entry);
    if (entry.count > max) {
      const e = policyErr(429, 'rate_limited', `Rate limit exceeded (${max} per ${Math.round(windowMs / 1000)}s per IP)`);
      e.retryAfter = Math.max(1, Math.ceil((entry.until - t) / 1000));
      throw e;
    }
    return { remaining: max - entry.count, reset_at: new Date(entry.until).toISOString() };
  };
}

const limiter = createRateLimiter();

export function clientIp(req) {
  // Vercel sets x-forwarded-for; behind other proxies the first hop is the
  // client. It is only used as a rate-limit bucket, never for authorization.
  const raw = req?.headers?.get?.('x-forwarded-for') || req?.headers?.get?.('x-real-ip') || '';
  const first = String(raw).split(',')[0].trim().slice(0, 64);
  return /^[0-9a-fA-F.:]+$/.test(first) ? first : 'unknown';
}

export function rateLimit(req, bucket, max, windowMs = 60000) {
  return limiter(`${bucket}|${clientIp(req)}`, { limit: max, windowMs });
}

/** Fetch with a hard timeout and a hard response-size cap (streamed). */
export async function fetchLimited(url, { fetchFn = fetch, timeoutMs = 8000, maxBytes = 2 * 1024 * 1024, ...init } = {}) {
  const r = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  const declared = Number(r.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw policyErr(502, 'upstream_too_large', 'Upstream response is too large');
  if (!r.body?.getReader) {
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > maxBytes) throw policyErr(502, 'upstream_too_large', 'Upstream response is too large');
    return { status: r.status, ok: r.ok, headers: r.headers, body: buf };
  }
  const reader = r.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* already closed */ }
      throw policyErr(502, 'upstream_too_large', 'Upstream response is too large');
    }
    chunks.push(Buffer.from(value));
  }
  return { status: r.status, ok: r.ok, headers: r.headers, body: Buffer.concat(chunks) };
}

export async function fetchJson(url, opts = {}) {
  const r = await fetchLimited(url, opts);
  let json = null;
  try { json = JSON.parse(r.body.toString('utf8')); } catch { /* caller decides */ }
  return { ...r, json };
}

export const iso = (t = Date.now()) => new Date(t).toISOString();

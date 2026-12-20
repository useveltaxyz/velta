import { neon } from '@neondatabase/serverless';
import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import {
  accountDailyCapMicro, sponsorDailyMicro, allowedModels, assertPaidModelCallable, configStatus, FEE, HARD, isListedEmail,
  FREE_LIMITS, freeModelsOnly, freeTiers, MAX_REQUEST_BYTES, maxRequestMicro, paidModelsEnabled, parseSessionToken,
  sanitizeCatalog, sanitizeFreeCatalog, streamingEnabled,
  sha256, signSessionToken, tiersFromEnv,
} from './policy.js';
import { meteredCompletion } from './metered.js';
import { ACCOUNTS_SCHEMA } from './accounts-schema.js';
import { holderConfig, holderDailyLimit } from './holder.js';
import { holderReserveConfig } from './holder-pool.js';

export { FEE, sha256 };
export const env = (k, d = '') => (process.env[k] || d).trim();
export const TIERS = tiersFromEnv();
export const ALLOWED_MODELS = allowedModels(process.env, TIERS);
export const killSwitchOn = () => /^(1|true|yes|on)$/i.test(env('VELTA_KILL_SWITCH'));
// Public sign-up: no allowlist gate. Operator powers stay operator-only.
export const isOperator = (email) => isListedEmail(email, env('VELTA_OPERATOR_EMAILS'));

export function status() { return configStatus(process.env); }

export const toMicro = (usd) => Math.round(Number(usd) * 1e6);
export const fromMicro = (m) => Number(m) / 1e6;

let _sql;
export function sql() {
  if (!_sql) {
    if (!env('DATABASE_URL')) throw httpErr(503, 'not_configured', 'The Velta database is not configured yet');
    _sql = neon(env('DATABASE_URL'));
  }
  return _sql;
}
let ready;
export function db() {
  if (!ready) ready = migrate().catch((e) => { ready = null; throw e; });
  return ready.then(() => sql());
}

async function migrate() {
  // Tables, backstop constraints and the money functions (velta_reserve /
  // velta_settle / velta_release / velta_move_agent_budget /
  // velta_close_agent) live in lib/accounts-schema.js, mirrored in
  // lib/accounts-schema.sql. Every statement is idempotent, so first use
  // on a fresh database and first use after a deploy do the same thing.
  // Reservation, settlement and refund are database functions so row locks,
  // cap checks and every balance change commit or roll back together; the
  // HTTP layer never does check-then-charge arithmetic.
  const q = sql();
  for (const statement of ACCOUNTS_SCHEMA) await q.query(statement);
}

export function httpErr(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
export function fail(e) {
  const status = e.status || 500;
  if (status >= 500 && !e.code) console.error(e);
  const headers = e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
  return Response.json({ error: { code: e.code || 'server_error', message: status >= 500 && !e.code ? 'Something went wrong' : e.message, ...(e.receipt ? { receipt: e.receipt } : {}) } }, { status, headers });
}
export const rid = (n = 16) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, '').slice(0, n);
export function sameOrigin(req) {
  const o = req.headers.get('origin');
  if (!o) return true;
  try { return new URL(o).host === (req.headers.get('x-forwarded-host') || req.headers.get('host')); } catch { return false; }
}
export function origin(req) {
  if (env('APP_URL')) return env('APP_URL').replace(/\/$/, '');
  const h = req.headers.get('x-forwarded-host') || req.headers.get('host');
  const p = req.headers.get('x-forwarded-proto') || 'https';
  return `${p}://${h}`;
}

export async function readJson(req, maxBytes = MAX_REQUEST_BYTES) {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw httpErr(413, 'request_too_large', `Request body must be at most ${maxBytes} bytes`);
  const text = await req.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw httpErr(413, 'request_too_large', `Request body must be at most ${maxBytes} bytes`);
  try { return JSON.parse(text || '{}'); } catch { throw httpErr(400, 'invalid_json', 'Request body must be valid JSON'); }
}

const COOKIE = 'velta_session';
// Server-side sessions. The cookie is a random token plus an HMAC (so a
// forged or stale cookie never reaches the database); the database keeps
// only sha256(token) with an expiry and a revocation timestamp. Sign-out
// and an operator sign-out-all therefore take effect on the next request,
// when a self-contained cookie happens to age out.
export async function setSession(uid) {
  if (!env('SESSION_SECRET')) throw httpErr(503, 'not_configured', 'Velta sign-in is not configured yet');
  const q = await db();
  const token = crypto.randomBytes(32).toString('base64url');
  await q`DELETE FROM sessions WHERE expires_at <= now() OR revoked_at < now() - interval '7 days'`;
  await q`INSERT INTO sessions(token_hash,user_id,expires_at,last_seen_at)
    VALUES(${sha256(token)},${uid},now() + (${HARD.sessionDays} * interval '1 day'),now())`;
  (await cookies()).set(COOKIE, signSessionToken(token, env('SESSION_SECRET')),
    { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: HARD.sessionDays * 86400 });
}
export async function clearSession() {
  const token = parseSessionToken((await cookies()).get(COOKIE)?.value, env('SESSION_SECRET'));
  (await cookies()).delete(COOKIE);
  if (token && env('DATABASE_URL')) {
    const q = await db();
    await q`UPDATE sessions SET revoked_at=now() WHERE token_hash=${sha256(token)} AND revoked_at IS NULL`;
  }
}
export async function sessionUid() {
  const token = parseSessionToken((await cookies()).get(COOKIE)?.value, env('SESSION_SECRET'));
  if (!token || !env('DATABASE_URL')) return null;
  const q = await db();
  const [r] = await q`SELECT user_id FROM sessions
    WHERE token_hash=${sha256(token)} AND revoked_at IS NULL AND expires_at > now()`;
  return r?.user_id || null;
}
export async function revokeSessions(uid) {
  const q = await db();
  await q`UPDATE sessions SET revoked_at=now() WHERE user_id=${uid} AND revoked_at IS NULL`;
}

export async function requireUser(req) {
  if (req && req.method !== 'GET' && !sameOrigin(req)) throw httpErr(403, 'bad_origin', 'Cross-site request refused');
  const uid = await sessionUid();
  if (!uid) throw httpErr(401, 'unauthorized', 'Sign in first');
  const q = await db();
  const [u] = await q`SELECT * FROM users WHERE id=${uid}`;
  if (!u) throw httpErr(401, 'unauthorized', 'Sign in first');
  return u;
}

export async function creditOnce(uid, amount, kind, description, ref) {
  const q = await db();
  const r = await q`WITH l AS (INSERT INTO ledger(user_id,kind,description,amount,ref) VALUES(${uid},${kind},${description},${amount},${ref}) ON CONFLICT (ref) DO NOTHING RETURNING amount)
    UPDATE users SET balance=balance+(SELECT amount FROM l) WHERE id=${uid} AND EXISTS(SELECT 1 FROM l) RETURNING balance`;
  return r.length > 0;
}

let catalogCache = null;
export async function getCatalog() {
  if (catalogCache && catalogCache.until > Date.now()) return catalogCache.data;
  let j;
  try {
    const r = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(10000), cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    j = await r.json();
  } catch {
    throw httpErr(503, 'pricing_unavailable', 'Verified model pricing is temporarily unavailable');
  }
  // Free-only (the live mode): verified $0 :free models only. Paid routing
  // exists behind BOTH VELTA_PAID_MODELS=1 and VELTA_UPSTREAM_FUNDED=1
  // (paidModelsEnabled); even then free models stay in the catalog so
  // flipping paid on can never break the free tier. Neither flag is set
  // live: the upstream key holds $0 and no credits were bought.
  let data;
  if (freeModelsOnly(process.env)) {
    data = sanitizeFreeCatalog(j.data);
  } else {
    const seen = new Set();
    data = [...sanitizeFreeCatalog(j.data), ...sanitizeCatalog(j.data, ALLOWED_MODELS)]
      .filter((m) => !seen.has(m.id) && seen.add(m.id));
  }
  catalogCache = { data, until: Date.now() + 10 * 60 * 1000 };
  return data;
}

function positiveInt(name, fallback, max) {
  const n = Number(env(name));
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

async function dbStore() {
  const q = await db();
  return {
    async rateLimit(bucket, limit, seconds) {
      const [r] = await q`
        INSERT INTO rate_limits(bucket, window_start, count)
        VALUES(${bucket}, to_timestamp(floor(extract(epoch FROM now()) / ${seconds}) * ${seconds}), 1)
        ON CONFLICT(bucket, window_start) DO UPDATE SET count = rate_limits.count + 1
        RETURNING count, GREATEST(1, ceil(extract(epoch FROM (window_start + (${seconds} * interval '1 second') - now()))))::int AS retry_after`;
      return { allowed: Number(r.count) <= limit, count: Number(r.count), retryAfter: Number(r.retry_after) };
    },
    // Early check only, so an obvious loop gets a clear error before pricing.
    // velta_reserve recounts under the key row lock and is the authority.
    async loopCount(keyId, promptHash) {
      const [{ n }] = await q`SELECT count(*)::int AS n FROM reservations
        WHERE key_id=${keyId} AND prompt_hash=${promptHash} AND status <> 'refunded'
        AND created_at > now() - interval '10 minutes'`;
      return n;
    },
    async reserve(a) {
      // A crashed function cannot strand credits forever. Upstream timeout
      // is 120 seconds, so a 15 minute hold is safely abandoned.
      await q`SELECT velta_release(id,'expired_hold') FROM reservations WHERE id IN (
        SELECT id FROM reservations WHERE status='held' AND created_at < now() - interval '15 minutes' LIMIT 50)`;
      const [r] = await q`SELECT * FROM velta_reserve(${a.id},${a.userId},${a.agentId},${a.keyId},${a.amount},${a.promptHash},${a.requestHash},${a.idempotencyHash},${accountDailyCapMicro(process.env)},${HARD.loopLimit})`;
      return r.result === 'ok' ? { ok: true } : {
        ok: false, code: r.result, status: r.existing_status,
        requestHashMatches: r.request_hash_matches, receiptId: r.existing_receipt,
      };
    },
    // Tops an account up to `need` from today's sponsored pool. The pool
    // counter only moves if the whole grant fits under the daily cap, in
    // one statement, so concurrent calls cannot overspend it.
    async sponsor({ userId, need, reservationId }) {
      const cap = sponsorDailyMicro(process.env);
      const [u] = await q`SELECT balance FROM users WHERE id=${userId}`;
      const grant = Number(need) - Number(u?.balance || 0);
      if (!cap || grant <= 0) return { granted: 0 };
      const [p] = await q`
        INSERT INTO rate_limits(bucket, window_start, count)
        SELECT 'sponsor:day', date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', ${grant}::int
        WHERE ${grant}::bigint <= ${cap}::bigint
        ON CONFLICT(bucket, window_start) DO UPDATE SET count = rate_limits.count + EXCLUDED.count
        WHERE rate_limits.count::bigint + EXCLUDED.count <= ${cap}::bigint
        RETURNING count`;
      if (!p) {
        // General pool used up: an active $VELTA holder draws from the
        // holder reserve instead, if the operator set one.
        const reserve = holderReserveConfig(process.env);
        if (reserve.enabled && holderConfig(process.env).enabled) {
          const base = holderConfig(process.env).baseDaily;
          const isHolder = (await holderDailyLimit(userId, { store: await holderStore() })) > base;
          if (isHolder) {
            const [h] = await q`
              INSERT INTO rate_limits(bucket, window_start, count)
              SELECT 'sponsor:holder:day', date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', ${grant}::int
              WHERE ${grant}::bigint <= ${reserve.reserveMicro}::bigint
              ON CONFLICT(bucket, window_start) DO UPDATE SET count = rate_limits.count + EXCLUDED.count
              WHERE rate_limits.count::bigint + EXCLUDED.count <= ${reserve.reserveMicro}::bigint
              RETURNING count`;
            if (h) {
              await creditOnce(userId, grant, 'sponsored_credit', 'Velta-sponsored model credits, $VELTA holder reserve (no cash value)', 'sponsor:' + reservationId);
              return { granted: grant, from: 'holder_reserve' };
            }
          }
        }
        throw httpErr(402, 'sponsored_pool_used_up',
          "Today's Velta-sponsored paid-model pool is used up or too small for this request. Free models still work, and the pool resets at 00:00 UTC.");
      }
      await creditOnce(userId, grant, 'sponsored_credit', 'Velta-sponsored model credits (no cash value)', 'sponsor:' + reservationId);
      return { granted: grant };
    },
    async refund(id, reason) {
      const [r] = await q`SELECT velta_release(${id},${reason}) AS ok`;
      return !!r.ok;
    },
    async settle(a) {
      const [r] = await q`SELECT velta_settle(${a.reservationId},${a.receiptId},${a.keyName},${a.model},${a.tier},${a.tokensIn},${a.tokensOut},${a.cost}) AS ok`;
      return !!r.ok;
    },
  };
}

// Alias routing table for a fetched catalog. Free-only (live): verified
// $0 :free models per tier. Paid mode (both opt-in flags): free models
// first in each tier, allowlisted paid fallbacks after; the reservation
// covers the most expensive model that could answer and settlement
// charges exact actual cost (fee 0) and refunds the remainder.
export function modelTiers(catalog, env = process.env) {
  if (freeModelsOnly(env)) return freeTiers(catalog);
  const allowed = catalog.map((m) => m.id);
  const free = freeTiers(catalog);
  return {
    fast: [...free.fast, ...TIERS.fast.filter((id) => allowed.includes(id))],
    mid: [...free.mid, ...TIERS.mid.filter((id) => allowed.includes(id))],
    top: [...free.top, ...TIERS.top.filter((id) => allowed.includes(id))],
  };
}
export { paidModelsEnabled };

// Model allowlists on an agent and on each of its ancestors intersect: a
// key bound to the agent can only call models on every list, and
// velta/auto only routes inside them. No list anywhere = any callable model.
async function agentAllowlist(agentId, userId, catalog) {
  const q = await db();
  const rows = await q`WITH RECURSIVE chain AS (
      SELECT id, parent_agent_id, allowed_models, 1 AS n FROM agents WHERE id=${agentId} AND user_id=${userId}
      UNION ALL
      SELECT a.id, a.parent_agent_id, a.allowed_models, c.n + 1 FROM agents a
        JOIN chain c ON a.id = c.parent_agent_id WHERE a.user_id=${userId} AND c.n < 5)
    SELECT allowed_models FROM chain WHERE allowed_models IS NOT NULL`;
  let out = catalog;
  for (const r of rows) {
    const set = new Set(r.allowed_models || []);
    out = out.filter((m) => set.has(m.id));
  }
  if (!out.length) throw httpErr(403, 'model_not_allowed', "None of the models on this agent's allowlist is callable right now");
  return out;
}

export async function complete({ user, key, body, idempotencyKey = null, signal = null }) {
  if (killSwitchOn()) throw httpErr(503, 'completions_disabled', 'Model calls are temporarily disabled by the operator');
  // Named paid model + unfunded upstream: honest 503 before any database
  // reservation or upstream call, never a silent free downgrade.
  assertPaidModelCallable(body?.model, process.env, ALLOWED_MODELS);
  // Fail closed on the whole setup, not just the provider key: no database,
  // session secret or Google config means no account call at all.
  if (!status().setupComplete) throw httpErr(503, 'not_configured', 'Velta accounts are not configured yet; no model call was made');
  const [store, catalog] = await Promise.all([dbStore(), getCatalog()]);
  const free = freeModelsOnly(process.env);
  // $VELTA holder tier: off unless the operator sets VELTA_HOLDER_TIER and
  // VELTA_HOLDER_MIN. Fails closed to the normal free limit.
  const accountDailyLimit = holderConfig(process.env).enabled
    ? await holderDailyLimit(user.id, { store: await holderStore() })
    : FREE_LIMITS.perAccountPerDay;
  if (free && !catalog.length) throw httpErr(503, 'free_models_unavailable', 'No verified $0 free model is in the live catalog right now');
  const callable = key.agent_id ? await agentAllowlist(key.agent_id, user.id, catalog) : catalog;
  const allowed = callable.map((m) => m.id);
  const tiers = modelTiers(callable);
  const upstreamHeaders = {
    Authorization: `Bearer ${env('OPENROUTER_API_KEY')}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': env('APP_URL', 'https://www.usevelta.xyz'), 'X-Title': 'Velta',
  };
  const result = await meteredCompletion({
    user, key, body, idempotencyKey, store, catalog: callable, allowed, tiers, enabled: true, signal,
    makeId: (prefix) => prefix + rid(18),
    limits: {
      keyPerMinute: positiveInt('VELTA_KEY_RATE_PER_MINUTE', 10, 300),
      userPerMinute: positiveInt('VELTA_USER_RATE_PER_MINUTE', 10, 600),
      loopLimit: HARD.loopLimit,
      maxRequestMicro: maxRequestMicro(process.env),
      streamingEnabled: streamingEnabled(process.env),
      // Public free tier: 10 requests per account per UTC day, inside the
      // shared OpenRouter free ceilings of 20/minute and 50/UTC day across
      // the whole Velta account. Account quota is checked first so an
      // account at its cap cannot burn the shared pool.
      // These count only $0 calls (see meteredCompletion), so they hold in
      // paid mode too and never block a paid call.
      accountDaily: { bucket: `free:user:${user.id}:day`, limit: accountDailyLimit, seconds: 86400 },
      global: [['free:minute', FREE_LIMITS.perMinute, 60], ['free:day', FREE_LIMITS.perDay, 86400]],
      sponsor: !free && sponsorDailyMicro(process.env) > 0 ? (a) => store.sponsor(a) : null,
    },
    fetchUpstream: async (payload) => {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(120000),
        headers: upstreamHeaders, body: JSON.stringify(payload),
      });
      const data = await r.json().catch(() => null);
      return { ok: r.ok, status: r.status, data, message: data?.error?.message };
    },
    fetchUpstreamStream: async (payload, { signal: abortSignal } = {}) => {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal: abortSignal
          ? AbortSignal.any([abortSignal, AbortSignal.timeout(120000)])
          : AbortSignal.timeout(120000),
        headers: upstreamHeaders, body: JSON.stringify(payload),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => null);
        return { ok: false, status: r.status, body: null, message: data?.error?.message };
      }
      return { ok: true, status: r.status, body: r.body };
    },
  });
  if (result.stream) return new Response(result.stream, { headers: result.headers });
  return Response.json(result.data, { headers: result.headers });
}

export async function keyFromAuth(req) {
  const h = req.headers.get('authorization') || '';
  const k = h.replace(/^Bearer\s+/i, '').trim();
  if (!/^vk_(beta|live)_[A-Za-z0-9]+$/.test(k)) throw httpErr(401, 'invalid_api_key', 'Send your Velta key as: Authorization: Bearer vk_beta_...');
  const q = await db();
  const [key] = await q`SELECT * FROM api_keys WHERE hash=${sha256(k)}`;
  if (!key) throw httpErr(401, 'invalid_api_key', 'Unknown API key');
  const [user] = await q`SELECT * FROM users WHERE id=${key.user_id}`;
  if (!user) throw httpErr(401, 'invalid_api_key', 'Unknown API key');
  return { key, user };
}

// Balance snapshot for /api/me and /api/balance. The only balance that
// exists is operator-issued test credits with no cash value: money
// balances and top-ups are fail-closed (no deposit address exists, no
// money is accepted, nothing here can be bought, transferred or cashed
// out). `available` is spendable now; `reserved` is held by in-flight
// calls (already deducted from available by velta_reserve); settlement
// charges exact upstream cost with fee 0 and refunds the hold remainder.
export async function balanceFor(user) {
  const q = await db();
  const [[held], [today]] = await Promise.all([
    q`SELECT COALESCE(SUM(amount),0)::bigint AS s FROM reservations WHERE user_id=${user.id} AND status='held'`,
    q`SELECT CASE WHEN daily_date=(now() AT TIME ZONE 'UTC')::date THEN daily_used ELSE 0 END AS s FROM users WHERE id=${user.id}`,
  ]);
  const available = fromMicro(user.balance);
  const reserved = fromMicro(held?.s || 0);
  return {
    kind: 'test_credits_no_cash_value',
    currency: 'USD_CREDITS_TEST_ONLY',
    available_usd: available,
    reserved_usd: reserved,
    total_usd: available + reserved,
    spent_today_usd: fromMicro(today?.s || 0),
    account_daily_cap_usd: accountDailyCapMicro(process.env) / 1e6,
    max_request_usd: maxRequestMicro(process.env) / 1e6,
    fee: FEE,
    money_balance_enabled: false,
    topups_enabled: false,
    note: 'Credits only, no cash value: operator-issued test credits and Velta-sponsored pool credits. Top-ups and money balances are not live; no money is being accepted and nothing can be withdrawn. Velta takes no fee: calls charge exact upstream cost.',
  };
}

// Top-up / payment intake, fail-closed by construction: every intake route
// returns this regardless of environment, body or headers. There is no
// deposit address to invent, no card checkout, and no code path from here
// to crediting a balance. Enabling real intake needs operator wallet,
// legal/operator + KYC/AML + refund policy, and a separate explicit order.
export const paymentsDisabled = () => Response.json(
  {
    error: { code: 'payments_disabled', message: 'Payments are not live yet. The public free tier needs no payment; top-ups and money balances are not available and no money is being accepted.' },
    topups: { enabled: false, accepts_money: false, deposit_address: null, fee: FEE },
  },
  { status: 403 },
);

// Postgres access for the $VELTA holder tier (lib/holder.js). Times are
// returned as epoch milliseconds so the pure logic in holder.js stays simple.
// Daily $VELTA holder credits (lib/holder-pool.js). The day row and its
// entitlements are written in one statement, so only one server instance can
// fix a day's list, and the shares can never add up to more than the pool.
export async function holderPoolStore() {
  const q = await db();
  return {
    async snapshot({ day, poolMicro, holdHours }) {
      const cut = new Date(Date.now() - holdHours * 3600_000);
      const fresh = new Date(Date.now() - 24 * 3600_000);
      await q`WITH elig AS (
          SELECT user_id FROM holder_wallets WHERE ok AND ok_since IS NOT NULL AND ok_since <= ${cut} AND checked_at >= ${fresh}),
        n AS (SELECT count(*)::int AS c FROM elig),
        d AS (INSERT INTO holder_pool_days(day, pool, eligible, share)
          SELECT ${day}, ${poolMicro}, n.c, CASE WHEN n.c > 0 THEN ${poolMicro}::bigint / n.c ELSE 0 END FROM n
          ON CONFLICT (day) DO NOTHING RETURNING day)
        INSERT INTO holder_pool_entitlements(day, user_id) SELECT ${day}, user_id FROM elig WHERE EXISTS (SELECT 1 FROM d)
        ON CONFLICT DO NOTHING`;
      const [r] = await q`SELECT day, pool, eligible, share FROM holder_pool_days WHERE day=${day}`;
      return r ? { day: r.day, pool: Number(r.pool), eligible: r.eligible, share: Number(r.share) } : null;
    },
    async getDay(day) {
      const [r] = await q`SELECT day, pool, eligible, share FROM holder_pool_days WHERE day=${day}`;
      return r ? { day: r.day, pool: Number(r.pool), eligible: r.eligible, share: Number(r.share) } : null;
    },
    async entitlement(day, userId) {
      const [r] = await q`SELECT claimed_at FROM holder_pool_entitlements WHERE day=${day} AND user_id=${userId}`;
      return r ? { entitled: true, claimed_at: r.claimed_at } : { entitled: false, claimed_at: null };
    },
    /** Marks the claim and credits the share once; false if not entitled or already claimed. */
    async claim(day, userId, share) {
      const rows = await q`UPDATE holder_pool_entitlements SET claimed_at=now()
        WHERE day=${day} AND user_id=${userId} AND claimed_at IS NULL RETURNING user_id`;
      if (!rows.length) return false;
      if (share > 0) {
        await creditOnce(userId, share, 'holder_pool_credit', '$VELTA holder credits, Velta-funded (no cash value)',
          'holderpool:' + new Date(day).toISOString().slice(0, 10) + ':' + userId);
      }
      return true;
    },
  };
}

// Tool directory (lib/directory.js). Listings and per-call receipts; no
// money moves. A directory call writes a zero-cost receipt (model
// "tool:<slug>") so the hourly seal covers it like a model call.
export async function directoryStore() {
  const q = await db();
  return {
    async list({ limit = 100 } = {}) {
      return q`SELECT id, owner_id, slug, name, description, endpoint, input_schema, homepage, status, hidden_reason, reports, calls, last_call_at, created_at, updated_at
        FROM tool_listings WHERE status='active' ORDER BY calls DESC, created_at DESC LIMIT ${limit}`;
    },
    async mine(ownerId) {
      return q`SELECT id, owner_id, slug, name, description, endpoint, input_schema, homepage, status, hidden_reason, reports, calls, last_call_at, created_at, updated_at
        FROM tool_listings WHERE owner_id=${ownerId} ORDER BY created_at`;
    },
    async get(slug) {
      const [r] = await q`SELECT id, owner_id, slug, name, description, endpoint, input_schema, homepage, status, hidden_reason, reports, calls, last_call_at, created_at, updated_at
        FROM tool_listings WHERE slug=${slug}`;
      return r || null;
    },
    /** Creates a listing unless the owner is at the cap; null when at the cap, 'taken' when the slug exists. */
    async create(ownerId, l, max) {
      const id = 'tl_' + rid(14);
      const rows = await q`INSERT INTO tool_listings(id, owner_id, slug, name, description, endpoint, input_schema, homepage)
        SELECT ${id}, ${ownerId}, ${l.slug}, ${l.name}, ${l.description}, ${l.endpoint},
          ${l.input_schema == null ? null : JSON.stringify(l.input_schema)}::jsonb, ${l.homepage ?? null}
        WHERE (SELECT count(*) FROM tool_listings WHERE owner_id=${ownerId}) < ${max}
        ON CONFLICT (slug) DO NOTHING RETURNING slug`;
      if (rows.length) return this.get(l.slug);
      const [{ n }] = await q`SELECT count(*)::int AS n FROM tool_listings WHERE owner_id=${ownerId}`;
      return n >= max ? null : 'taken';
    },
    /** Owner edit. An operator-hidden listing cannot be set active by its owner. */
    async update(ownerId, slug, c) {
      const has = (k) => Object.prototype.hasOwnProperty.call(c, k);
      const rows = await q`UPDATE tool_listings SET
          name = CASE WHEN ${has('name')} THEN ${c.name ?? null} ELSE name END,
          description = CASE WHEN ${has('description')} THEN ${c.description ?? null} ELSE description END,
          endpoint = CASE WHEN ${has('endpoint')} THEN ${c.endpoint ?? null} ELSE endpoint END,
          input_schema = CASE WHEN ${has('input_schema')} THEN ${c.input_schema == null ? null : JSON.stringify(c.input_schema)}::jsonb ELSE input_schema END,
          homepage = CASE WHEN ${has('homepage')} THEN ${c.homepage ?? null} ELSE homepage END,
          status = CASE WHEN ${has('status')} AND status <> 'hidden' THEN ${c.status ?? 'active'} ELSE status END,
          updated_at = now()
        WHERE owner_id=${ownerId} AND slug=${slug} RETURNING slug`;
      return rows.length ? this.get(slug) : null;
    },
    async remove(ownerId, slug) {
      const rows = await q`DELETE FROM tool_listings WHERE owner_id=${ownerId} AND slug=${slug} RETURNING id`;
      if (rows.length) await q`DELETE FROM tool_listing_reports WHERE listing_id=${rows[0].id}`;
      return rows.length > 0;
    },
    /** One report per account per listing; at `hideAt` reports an active listing is hidden. */
    async report(listingId, reporterId, reason, hideAt) {
      const ins = await q`INSERT INTO tool_listing_reports(listing_id, reporter_id, reason)
        VALUES(${listingId}, ${reporterId}, ${reason}) ON CONFLICT DO NOTHING RETURNING listing_id`;
      if (!ins.length) return { counted: false };
      const [r] = await q`UPDATE tool_listings SET reports = reports + 1,
          status = CASE WHEN reports + 1 >= ${hideAt} AND status = 'active' THEN 'hidden' ELSE status END,
          hidden_reason = CASE WHEN reports + 1 >= ${hideAt} AND status = 'active' THEN 'reported' ELSE hidden_reason END,
          updated_at = now()
        WHERE id=${listingId} RETURNING status`;
      return { counted: true, hidden: r?.status === 'hidden' };
    },
    async operatorSet(slug, status, reason) {
      const rows = await q`UPDATE tool_listings SET status=${status},
          hidden_reason = ${status === 'hidden' ? (reason || 'operator') : null},
          reports = CASE WHEN ${status} = 'active' THEN 0 ELSE reports END, updated_at = now()
        WHERE slug=${slug} RETURNING slug`;
      if (rows.length && status === 'active') {
        await q`DELETE FROM tool_listing_reports WHERE listing_id IN (SELECT id FROM tool_listings WHERE slug=${slug})`;
      }
      return rows.length ? this.get(slug) : null;
    },
    /** Fixed-window counter in the shared rate_limits table; true when allowed. */
    async allow(bucket, limit, seconds = 60) {
      const [r] = await q`INSERT INTO rate_limits(bucket, window_start, count)
        VALUES(${bucket}, to_timestamp(floor(extract(epoch FROM now()) / ${seconds}) * ${seconds}), 1)
        ON CONFLICT(bucket, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`;
      return Number(r.count) <= limit;
    },
    /** Zero-cost receipt for one directory call, plus the listing's call count. */
    async recordCall({ receiptId, listing, userId, agentId = null, keyId = null, commitment }) {
      await q`INSERT INTO receipts(id, user_id, agent_id, key_id, model, tier, tokens_in, tokens_out, cost, prompt_hash)
        VALUES(${receiptId}, ${userId}, ${agentId}, ${keyId}, ${'tool:' + listing.slug}, 'directory', 0, 0, 0, ${commitment})`;
      await q`UPDATE tool_listings SET calls = calls + 1, last_call_at = now() WHERE id=${listing.id}`;
    },
  };
}

export async function holderStore() {
  const q = await db();
  const ms = (t) => (t ? new Date(t).getTime() : null);
  return {
    async getHolder(userId) {
      const [r] = await q`SELECT address, ok, ok_since, checked_at, balance FROM holder_wallets WHERE user_id=${userId}`;
      return r ? { address: r.address, ok: r.ok, ok_since: ms(r.ok_since), checked_at: ms(r.checked_at), balance: r.balance } : null;
    },
    async saveHolder(userId, row) {
      await q`UPDATE holder_wallets SET ok=${row.ok},
        ok_since=${row.ok_since ? new Date(row.ok_since) : null},
        checked_at=${row.checked_at ? new Date(row.checked_at) : null},
        balance=${row.balance ?? null}
        WHERE user_id=${userId} AND address=${row.address}`;
    },
    async putNonce({ nonce, userId, address, message, ttlSeconds }) {
      await q`DELETE FROM holder_nonces WHERE expires_at < now()`;
      await q`INSERT INTO holder_nonces(nonce,user_id,address,message,expires_at)
        VALUES(${nonce},${userId},${address},${message},now() + make_interval(secs => ${ttlSeconds}))`;
    },
    // Single use: the row is deleted as it is read.
    async takeNonce(nonce, userId) {
      const [r] = await q`DELETE FROM holder_nonces WHERE nonce=${nonce} AND user_id=${userId} AND expires_at > now()
        RETURNING address, message`;
      return r || null;
    },
    async linkWallet(userId, row) {
      const [taken] = await q`SELECT user_id FROM holder_wallets WHERE address=${row.address} AND user_id<>${userId}`;
      if (taken) return false;
      await q`INSERT INTO holder_wallets(user_id,address,ok,ok_since,checked_at,balance)
        VALUES(${userId},${row.address},${row.ok},${row.ok_since ? new Date(row.ok_since) : null},
               ${row.checked_at ? new Date(row.checked_at) : null},${row.balance ?? null})
        ON CONFLICT (user_id) DO UPDATE SET address=EXCLUDED.address, ok=EXCLUDED.ok, ok_since=EXCLUDED.ok_since,
          checked_at=EXCLUDED.checked_at, balance=EXCLUDED.balance, linked_at=now()`;
      return true;
    },
    async unlinkWallet(userId) {
      await q`DELETE FROM holder_wallets WHERE user_id=${userId}`;
    },
  };
}

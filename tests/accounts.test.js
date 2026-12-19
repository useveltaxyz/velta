// Account hard limits, public sign-up, sessions and fail-closed config.
// The money functions themselves are proven against real PostgreSQL in
// tests/accounts-postgres.test.js; this file covers the pure policy the
// routes apply before anything reaches the database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  accountDailyCapMicro, agentDepth, configStatus, HARD, isListedEmail,
  keyExpiryDays, keyTransition, maxRequestMicro, narrowCap, parseSessionToken,
  pkceChallenge, signSessionToken, timingSafeStringEqual, usdToMicro,
  validateCompletion,
} from '../lib/policy.js';
import { meteredCompletion } from '../lib/metered.js';
import { ACCOUNTS_SCHEMA, ACCOUNTS_SCHEMA_SQL } from '../lib/accounts-schema.js';

test('operator ceilings fail closed: blank, zero or garbage means the default', () => {
  for (const env of [{}, { VELTA_ACCOUNT_DAILY_CAP_USD: '' }, { VELTA_ACCOUNT_DAILY_CAP_USD: '0' },
    { VELTA_ACCOUNT_DAILY_CAP_USD: '-3' }, { VELTA_ACCOUNT_DAILY_CAP_USD: 'unlimited' }]) {
    assert.equal(accountDailyCapMicro(env), 5_000_000);
  }
  assert.equal(accountDailyCapMicro({ VELTA_ACCOUNT_DAILY_CAP_USD: '12.5' }), 12_500_000);
  assert.equal(accountDailyCapMicro({ VELTA_ACCOUNT_DAILY_CAP_USD: '999999' }), 1000_000_000);
  assert.equal(maxRequestMicro({}), 2_000_000);
  assert.equal(maxRequestMicro({ VELTA_MAX_REQUEST_USD: '0' }), 2_000_000);
});

test('owner amounts are exact micro-credits under a server ceiling', () => {
  assert.equal(usdToMicro('1.25'), 1_250_000);
  assert.equal(usdToMicro(0.000001), 1);
  assert.equal(usdToMicro('', { allowZero: true }), 0);
  for (const bad of ['-1', 'abc', '1e3', '0', '1.1234567', NaN, Infinity, 1001, '1000.01']) {
    assert.throws(() => usdToMicro(bad), undefined, String(bad));
  }
  assert.throws(() => usdToMicro(26, { maxMicro: HARD.maxGrantMicro }), (e) => e.code === 'limit_too_high');
});

test('a sub-agent limit can only narrow its parent', () => {
  assert.equal(narrowCap(500_000, 1_000_000), 500_000);
  assert.equal(narrowCap(0, 1_000_000), 1_000_000); // "no cap" inherits, never escapes
  assert.equal(narrowCap(0, 0), 0);
  assert.equal(narrowCap(500_000, null), 500_000);
  assert.throws(() => narrowCap(2_000_000, 1_000_000), (e) => e.code === 'limit_above_parent');
  assert.equal(agentDepth(null), 1);
  assert.equal(agentDepth({ depth: 2 }), 3);
  assert.throws(() => agentDepth({ depth: 3 }), (e) => e.code === 'agent_too_deep');
});

test('revoked keys are terminal and expiry is bounded', () => {
  assert.equal(keyTransition('active', 'paused'), 'paused');
  assert.equal(keyTransition('paused', 'active'), 'active');
  assert.throws(() => keyTransition('revoked', 'active'), (e) => e.code === 'key_revoked');
  assert.throws(() => keyTransition('active', 'revoked'), (e) => e.code === 'bad_status');
  assert.equal(keyExpiryDays(''), null);
  assert.equal(keyExpiryDays(30), 30);
  for (const bad of [0, -1, 366, 1.5, 'soon']) assert.throws(() => keyExpiryDays(bad));
});

test('operator list is exact, case-insensitive, never wildcards', () => {
  const list = 'Owner@Example.com, tester@example.com';
  assert.equal(isListedEmail('owner@example.com', list), true);
  assert.equal(isListedEmail(' TESTER@example.com ', list), true);
  assert.equal(isListedEmail('owner@example.com.evil.test', list), false);
  assert.equal(isListedEmail('anyone@example.com', list), false);
  assert.equal(isListedEmail('owner@example.com', ''), false);
  assert.equal(isListedEmail(null, list), false);
  assert.equal(isListedEmail('owner@example.com', '*@example.com'), false);
});

test('session cookie: HMAC verified, tampering and wrong secret refused', () => {
  const token = 'a'.repeat(43);
  const cookie = signSessionToken(token, 'secret-one');
  assert.equal(parseSessionToken(cookie, 'secret-one'), token);
  assert.equal(parseSessionToken(cookie, 'secret-two'), null);
  assert.equal(parseSessionToken('b'.repeat(43) + cookie.slice(43), 'secret-one'), null);
  assert.equal(parseSessionToken(token, 'secret-one'), null); // unsigned
  assert.equal(parseSessionToken('', 'secret-one'), null);
  assert.equal(parseSessionToken(cookie, ''), null);
  assert.equal(timingSafeStringEqual('state-1', 'state-1'), true);
  assert.equal(timingSafeStringEqual('state-1', 'state-2'), false);
  assert.equal(timingSafeStringEqual('', ''), false);
  // RFC 7636 appendix B vector
  assert.equal(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('every missing setup piece keeps sign-in and completions off', () => {
  const full = {
    DATABASE_URL: 'x', SESSION_SECRET: 'x', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x',
    OPENROUTER_API_KEY: 'x',
    VELTA_OPERATOR_EMAILS: 'a@example.com', APP_URL: 'https://example.com', VELTA_KILL_SWITCH: '0',
  };
  assert.equal(configStatus(full).completionsEnabled, true);
  for (const k of Object.keys(full).filter((x) => !['VELTA_KILL_SWITCH', 'VELTA_OPERATOR_EMAILS'].includes(x))) {
    const s = configStatus({ ...full, [k]: '' });
    assert.equal(s.completionsEnabled, false, k);
    assert.equal(s.setupComplete, false, k);
  }
  assert.equal(configStatus({ ...full, VELTA_KILL_SWITCH: '1' }).completionsEnabled, false);
  assert.equal(configStatus({}).accountDailyCapUsd, 5);
  assert.equal(configStatus({}).paymentsEnabled, false);
  // Public: no invite list exists and missing operator config never blocks
  // sign-up or the free tier; operator powers just stay off.
  const pub = configStatus({ ...full, VELTA_OPERATOR_EMAILS: '' });
  assert.equal(pub.publicSignUp, true);
  assert.equal(pub.completionsEnabled, true);
  assert.equal(pub.operator, false);
  assert.equal(pub.freePerAccountPerDay, 10);
  assert.equal(pub.maxKeysPerAccount, 5);
  assert.equal(HARD.maxKeys, 5);
});

test('an agent cannot smuggle limits, budgets or flags into a completion', () => {
  const allowed = ['test/model'];
  const tiers = { fast: allowed, mid: allowed, top: allowed };
  const body = { model: 'test/model', messages: [{ role: 'user', content: 'hi' }] };
  for (const field of ['daily_cap', 'cap', 'balance', 'budget', 'kill_switch', 'status',
    'parent_agent_id', 'account_daily_cap', 'loop_limit', 'user_id', 'agent_id']) {
    assert.throws(() => validateCompletion({ ...body, [field]: 999999 }, { allowed, tiers }),
      (e) => e.code === 'unsupported_field', field);
  }
});

const allowed = ['test/model'];
const catalog = [{ id: 'test/model', name: 'T', context_length: 100000, pricing: { prompt: 0.000001, completion: 0.00001, request: 0 } }];
const freeCatalog = [{ id: 'test/model', name: 'T', context_length: 100000, pricing: { prompt: 0, completion: 0, request: 0 } }];
function run(store, over = {}) {
  return meteredCompletion({
    user: { id: 'u1' }, key: { id: 'k1', name: 'k', agent_id: null },
    body: { model: 'test/model', messages: [{ role: 'user', content: 'hello' }], max_tokens: 100 },
    store, catalog, allowed, tiers: { fast: allowed, mid: allowed, top: allowed },
    makeId: (p) => p + Math.random().toString(36).slice(2, 10),
    limits: { keyPerMinute: 100, userPerMinute: 100, loopLimit: 20, maxRequestMicro: 2000000 },
    fetchUpstream: async () => { throw new Error('upstream must not be called'); },
    ...over,
  });
}
const refusing = (code) => ({
  rateLimit: async () => ({ allowed: true }),
  loopCount: async () => 0,
  reserve: async () => ({ ok: false, code }),
  refund: async () => true, settle: async () => true,
});

test('database refusals map to honest errors and never reach upstream', async () => {
  for (const [code, status] of [['key_revoked', 401], ['key_expired', 401], ['key_paused', 401],
    ['agent_paused', 403], ['account_paused', 403], ['loop_detected', 409],
    ['account_daily_cap_reached', 402], ['key_daily_cap_reached', 402],
    ['daily_cap_reached', 402], ['insufficient_budget', 402]]) {
    await assert.rejects(run(refusing(code)), (e) => e.code === code && e.status === status, code);
  }
});

test('per-request ceiling and kill switch stop calls before any hold', async () => {
  let reserves = 0;
  const store = { ...refusing('ok'), reserve: async () => { reserves++; return { ok: true }; } };
  await assert.rejects(
    run(store, { limits: { keyPerMinute: 100, userPerMinute: 100, loopLimit: 20, maxRequestMicro: 100 } }),
    (e) => e.code === 'request_too_expensive');
  await assert.rejects(run(store, { enabled: false }), (e) => e.code === 'completions_disabled');
  assert.equal(reserves, 0);
});

test('accounts-schema.sql is exactly the schema core.js runs', () => {
  const onDisk = readFileSync(new URL('../lib/accounts-schema.sql', import.meta.url), 'utf8');
  assert.equal(onDisk, ACCOUNTS_SCHEMA_SQL);
  const sql = ACCOUNTS_SCHEMA.join('\n');
  for (const fn of ['velta_reserve', 'velta_settle', 'velta_release', 'velta_move_agent_budget',
    'velta_close_agent', 'velta_lock_agent_chain']) assert.ok(sql.includes(`FUNCTION ${fn}`), fn);
  assert.ok(!/DROP TABLE|TRUNCATE|DELETE FROM users/i.test(sql));
  assert.ok(sql.includes('token_hash TEXT PRIMARY KEY')); // sessions hashed, never raw
  assert.ok(sql.includes('hash TEXT UNIQUE NOT NULL')); // keys hashed, never raw
});

test('per-account daily free quota refuses honestly before upstream or reserve', async () => {
  let reserves = 0;
  const store = {
    rateLimit: async (bucket) => bucket.includes(':day')
      ? { allowed: false, count: 11, retryAfter: 3600 }
      : { allowed: true },
    loopCount: async () => 0,
    reserve: async () => { reserves++; return { ok: true }; },
    refund: async () => true, settle: async () => true,
  };
  await assert.rejects(
    run(store, { catalog: freeCatalog, limits: { keyPerMinute: 10, userPerMinute: 10, loopLimit: 20, maxRequestMicro: 2000000,
      accountDaily: { bucket: 'free:user:u1:day', limit: 10, seconds: 86400 } } }),
    (e) => e.code === 'daily_free_quota_reached' && e.status === 429
      && /10 free requests per account per UTC day/.test(e.message) && e.retryAfter === 3600);
  assert.equal(reserves, 0);
});

test('free quotas count only $0 calls: a paid call is never blocked by them', async () => {
  let reserves = 0;
  const store = {
    rateLimit: async (bucket) => bucket.includes(':day') || bucket.startsWith('free:')
      ? { allowed: false, count: 99, retryAfter: 3600 } : { allowed: true },
    loopCount: async () => 0,
    reserve: async () => { reserves++; return { ok: false, code: 'insufficient_balance' }; },
    refund: async () => true, settle: async () => true,
  };
  await assert.rejects(
    run(store, { limits: { keyPerMinute: 10, userPerMinute: 10, loopLimit: 20, maxRequestMicro: 2000000,
      accountDaily: { bucket: 'free:user:u1:day', limit: 10, seconds: 86400 },
      global: [['free:day', 50, 86400]] } }),
    (e) => e.code === 'insufficient_balance');
  assert.equal(reserves, 1);
});

test('sponsor pool: tops an account key up before the hold, never an agent key', async () => {
  const calls = [];
  const store = {
    rateLimit: async () => ({ allowed: true }), loopCount: async () => 0,
    reserve: async () => ({ ok: false, code: 'insufficient_balance' }),
    refund: async () => true, settle: async () => true,
  };
  const sponsor = async (a) => { calls.push(a); return { granted: a.need }; };
  const limits = { keyPerMinute: 10, userPerMinute: 10, loopLimit: 20, maxRequestMicro: 2000000, sponsor };
  await assert.rejects(run(store, { limits }), (e) => e.code === 'insufficient_balance');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].userId, 'u1');
  assert.ok(calls[0].need > 0 && /^h_/.test(calls[0].reservationId));
  await assert.rejects(run(store, { limits, key: { id: 'k2', name: 'a', agent_id: 'ag1' } }), (e) => e.code === 'insufficient_balance');
  await assert.rejects(run(store, { limits, catalog: freeCatalog }), () => true);
  assert.equal(calls.length, 1, 'agent keys and $0 calls are never sponsored');
});

test('sponsor pool: a refusal stops the call before any hold', async () => {
  let reserves = 0;
  const store = {
    rateLimit: async () => ({ allowed: true }), loopCount: async () => 0,
    reserve: async () => { reserves++; return { ok: true }; },
    refund: async () => true, settle: async () => true,
  };
  const sponsor = async () => { const e = new Error('used up'); e.code = 'sponsored_pool_used_up'; e.status = 402; throw e; };
  await assert.rejects(run(store, { limits: { keyPerMinute: 10, userPerMinute: 10, loopLimit: 20, maxRequestMicro: 2000000, sponsor } }),
    (e) => e.code === 'sponsored_pool_used_up');
  assert.equal(reserves, 0);
});

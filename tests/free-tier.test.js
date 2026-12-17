import test from 'node:test';
import assert from 'node:assert/strict';
import { meteredCompletion } from '../lib/metered.js';
import { configStatus, sanitizeCatalog, validateCompletion } from '../lib/policy.js';

const allowed = ['test/model'];
const tiers = { fast: allowed, mid: allowed, top: allowed };
const catalog = [{ id: 'test/model', name: 'Test', context_length: 100000, pricing: { prompt: 0.000001, completion: 0.00001, request: 0 } }];
const body = { model: 'test/model', messages: [{ role: 'user', content: 'hello' }], max_tokens: 100 };

// Mock DB with a serialized write queue. It mirrors the contract of the
// Postgres functions: checks and deductions happen in one critical section.
function mock({ balance = 100000, budget = 100000, keyCap = null, dailyCap = 0 } = {}) {
  const s = {
    balance, budget, keyCap, dailyCap, dailyUsed: 0, keySpent: 0, keyReserved: 0,
    reservations: new Map(), rates: new Map(), receipts: [],
  };
  let queue = Promise.resolve();
  const atomic = (fn) => (queue = queue.then(fn, fn));
  const store = {
    rateLimit: (bucket, limit) => atomic(() => {
      const n = (s.rates.get(bucket) || 0) + 1; s.rates.set(bucket, n);
      return { allowed: n <= limit, count: n, retryAfter: 60 };
    }),
    loopCount: async (keyId, hash) => [...s.reservations.values()].filter((x) => x.keyId === keyId && x.promptHash === hash && x.status !== 'refunded').length,
    reserve: (a) => atomic(() => {
      if (a.idempotencyHash) {
        const x = [...s.reservations.values()].find((r) => r.idempotencyHash === a.idempotencyHash);
        if (x) return { ok: false, code: 'duplicate', status: x.status, requestHashMatches: x.requestHash === a.requestHash, receiptId: x.receiptId };
      }
      if (s.keyCap !== null && s.keySpent + s.keyReserved + a.amount > s.keyCap) return { ok: false, code: 'key_limit_reached' };
      if (a.agentId) {
        if (s.dailyCap && s.dailyUsed + a.amount > s.dailyCap) return { ok: false, code: 'daily_cap_reached' };
        if (s.budget < a.amount) return { ok: false, code: 'insufficient_budget' };
        s.budget -= a.amount; s.dailyUsed += a.amount;
      } else {
        if (s.balance < a.amount) return { ok: false, code: 'insufficient_balance' };
        s.balance -= a.amount;
      }
      s.keyReserved += a.amount;
      s.reservations.set(a.id, { ...a, status: 'held' });
      return { ok: true };
    }),
    refund: (id) => atomic(() => {
      const x = s.reservations.get(id); if (!x || x.status !== 'held') return false;
      s.keyReserved -= x.amount;
      if (x.agentId) { s.budget += x.amount; s.dailyUsed -= x.amount; } else s.balance += x.amount;
      x.status = 'refunded'; return true;
    }),
    settle: (a) => atomic(() => {
      const x = s.reservations.get(a.reservationId);
      if (!x || x.status !== 'held' || a.cost > x.amount) return false;
      const excess = x.amount - a.cost;
      s.keyReserved -= x.amount; s.keySpent += a.cost;
      if (x.agentId) { s.budget += excess; s.dailyUsed -= excess; } else s.balance += excess;
      x.status = 'settled'; x.receiptId = a.receiptId; s.receipts.push(a); return true;
    }),
  };
  return { s, store };
}

let seq = 0;
function run(m, over = {}) {
  return meteredCompletion({
    user: { id: 'u1' }, key: { id: 'k1', name: 'test', agent_id: null }, body,
    store: m.store, catalog, allowed, tiers, makeId: (p) => p + (++seq),
    fetchUpstream: async () => ({ ok: true, status: 200, data: { model: 'test/model', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 } } }),
    ...over,
  });
}

test('concurrent calls cannot reserve the same credits twice', async () => {
  const m = mock({ balance: 5000 });
  const slow = async () => { await new Promise((r) => setTimeout(r, 25)); return { ok: true, status: 200, data: { model: 'test/model', choices: [{}], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.0001 } } }; };
  const rs = await Promise.allSettled([run(m, { fetchUpstream: slow }), run(m, { fetchUpstream: slow })]);
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(rs.find((r) => r.status === 'rejected').reason.code, 'insufficient_balance');
  assert.ok(m.s.balance >= 0);
});

test('settlement charges actual cost and refunds the excess hold', async () => {
  const m = mock({ balance: 100000 });
  const r = await run(m);
  assert.equal(r.data.velta.cost_usd, 0.0001);
  assert.equal(m.s.balance, 100000 - 100);
  assert.equal(m.s.keyReserved, 0);
  assert.ok(r.data.velta.refunded_usd > 0);
});

test('upstream failure refunds the whole reservation', async () => {
  const m = mock({ balance: 100000 });
  await assert.rejects(run(m, { fetchUpstream: async () => ({ ok: false, status: 502, message: 'down' }) }), /no charge/);
  assert.equal(m.s.balance, 100000);
  assert.equal(m.s.keyReserved, 0);
});

test('key and agent daily caps include the maximum-cost hold', async () => {
  await assert.rejects(run(mock({ keyCap: 1000 })), (e) => e.code === 'key_limit_reached');
  const m = mock({ dailyCap: 1000 });
  await assert.rejects(run(m, { key: { id: 'k1', name: 'a', agent_id: 'a1' } }), (e) => e.code === 'daily_cap_reached');
  assert.equal(m.s.budget, 100000);
});

test('idempotency key is never charged or sent upstream twice', async () => {
  const m = mock(); let calls = 0;
  const fetchUpstream = async () => { calls++; return { ok: true, status: 200, data: { model: 'test/model', choices: [{}], usage: { cost: 0.0001 } } }; };
  await run(m, { idempotencyKey: 'request-123', fetchUpstream });
  await assert.rejects(run(m, { idempotencyKey: 'request-123', fetchUpstream }), (e) => e.code === 'request_already_processed');
  await assert.rejects(run(m, { idempotencyKey: 'request-123', body: { ...body, max_tokens: 101 }, fetchUpstream }), (e) => e.code === 'idempotency_conflict');
  assert.equal(calls, 1);
});

test('rate limit and kill switch stop calls before upstream', async () => {
  const m = mock(); let calls = 0;
  const fetchUpstream = async () => { calls++; return { ok: true, status: 200, data: { model: 'test/model', choices: [{}], usage: { cost: 0.0001 } } }; };
  await run(m, { fetchUpstream, limits: { keyPerMinute: 1, userPerMinute: 10 } });
  await assert.rejects(run(m, { fetchUpstream, limits: { keyPerMinute: 1, userPerMinute: 10 } }), (e) => e.status === 429);
  await assert.rejects(run(mock(), { enabled: false, fetchUpstream }), (e) => e.code === 'completions_disabled');
  assert.equal(calls, 1);
});

test('strict allowlist rejects tools, images, unknown models and non-boolean stream', () => {
  for (const b of [
    { ...body, stream: 'yes' }, { ...body, tools: [] }, { ...body, model: 'other/model' },
    { ...body, messages: [{ role: 'user', content: [{ type: 'image_url' }] }] },
    { ...body, max_tokens: 99999 }, { ...body, provider: { sort: 'price' } },
  ]) assert.throws(() => validateCompletion(b, { allowed, tiers }));
});

test('sentinel, negative, free and incomplete catalog prices fail closed', () => {
  const data = [
    { id: 'test/model', pricing: { prompt: '-1', completion: '-1' } },
    { id: 'test/model', pricing: { prompt: '0', completion: '0' } },
    { id: 'test/model', pricing: { prompt: '0.000001' } },
    { id: 'other/model', pricing: { prompt: '0.000001', completion: '0.000002' } },
  ];
  assert.deepEqual(sanitizeCatalog(data, allowed), []);
});

test('missing database, OAuth or provider config fails closed', () => {
  const empty = configStatus({ VELTA_KILL_SWITCH: '0' });
  assert.equal(empty.signInReady, false);
  assert.equal(empty.setupComplete, false);
  assert.equal(empty.completionsEnabled, false);
  assert.equal(empty.paymentsEnabled, false);
  const full = {
    DATABASE_URL: 'x', SESSION_SECRET: 'x', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x',
    OPENROUTER_API_KEY: 'x',
    VELTA_OPERATOR_EMAILS: 'a@example.com', APP_URL: 'https://example.com', VELTA_KILL_SWITCH: '1',
  };
  assert.equal(configStatus(full).setupComplete, true);
  assert.equal(configStatus(full).completionsEnabled, false);
  assert.equal(configStatus({ ...full, VELTA_KILL_SWITCH: '0' }).completionsEnabled, true);
  assert.equal(configStatus({ ...full, DATABASE_URL: '', VELTA_KILL_SWITCH: '0' }).completionsEnabled, false);
});

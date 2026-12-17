// Real-Postgres tests for the account money functions.
//
// These run lib/accounts-schema.js verbatim in PGlite (PostgreSQL compiled
// to WASM) and call velta_reserve / velta_settle / velta_release /
// velta_move_agent_budget / velta_close_agent exactly as lib/core.js does,
// plus end-to-end meteredCompletion calls against that database. PGlite is
// not a runtime dependency, so without it the file skips:
//   npm i -D @electric-sql/pglite          (or point VELTA_PGLITE at a copy)
//   node --test tests/accounts-postgres.test.js
// Note on concurrency: PGlite is one connection, so parallel calls queue
// at the database. That proves the checks and deductions are one atomic
// function call with no check-then-charge gap in JS; row-lock contention
// between separate connections is Postgres's own guarantee, not re-proven
// here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNTS_SCHEMA } from '../lib/accounts-schema.js';
import { meteredCompletion } from '../lib/metered.js';

let PGlite = null;
try { ({ PGlite } = await import(process.env.VELTA_PGLITE || '@electric-sql/pglite')); } catch { /* skip below */ }

const skip = PGlite ? false : 'PGlite not installed (see file header)';
let db;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const n = (v) => Number(v);

async function fresh() {
  await q(`TRUNCATE users, agents, api_keys, ledger, receipts, reservations, rate_limits, sessions`);
  await q(`INSERT INTO users(id,email,balance) VALUES('u1','owner@example.com',1000000)`);
  await q(`INSERT INTO api_keys(id,user_id,name,prefix,hash) VALUES('k1','u1','main','vk_beta_aaa','hash-k1')`);
}
const agent = (id, { parent = null, depth = 1, budget = 0, daily = 0, status = 'active', num } = {}) =>
  q(`INSERT INTO agents(id,user_id,name,num,budget,daily_cap,status,parent_agent_id,depth)
     VALUES($1,'u1',$1,$2,$3,$4,$5,$6,$7)`,
    [id, num || (100000 + Math.floor(Math.random() * 800000)), budget, daily, status, parent, depth]);
const key = (id, agentId = null, extra = '') =>
  q(`INSERT INTO api_keys(id,user_id,agent_id,name,prefix,hash) VALUES($1,'u1',$2,$1,'vk_beta_x',$3) ${extra}`,
    [id, agentId, 'hash-' + id]);
const reserve = (id, o = {}) => one(
  `SELECT * FROM velta_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [id, o.user || 'u1', o.agent || null, o.key || 'k1', o.amount ?? 100000,
   o.prompt || 'p-' + id, o.request || 'r-' + id, o.idem || null,
   o.accountCap ?? 5000000, o.loop ?? 20]);
const user = () => one(`SELECT * FROM users WHERE id='u1'`);
const row = (table, id) => one(`SELECT * FROM ${table} WHERE id=$1`, [id]);

test('schema applies twice and backstop constraints hold', { skip }, async () => {
  db = new PGlite();
  for (const s of ACCOUNTS_SCHEMA) await db.query(s);
  for (const s of ACCOUNTS_SCHEMA) await db.query(s); // deploy-again safe
  await fresh();
  await assert.rejects(q(`UPDATE users SET balance=-1 WHERE id='u1'`), /users_balance_nonneg/);
  await assert.rejects(agent('deep', { depth: 4, parent: 'x' }), /agents_shape_known/);
  await assert.rejects(q(`UPDATE api_keys SET status='zombie' WHERE id='k1'`), /api_keys_status_known/);
  const tables = (await q(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1`)).map((r) => r.tablename);
  for (const t of ['users', 'sessions', 'api_keys', 'agents', 'ledger', 'receipts', 'reservations', 'rate_limits']) {
    assert.ok(tables.includes(t), t);
  }
});

test('reservation checks every cap: key total, key daily, agent, ancestor, account', { skip }, async () => {
  await fresh();
  await q(`UPDATE api_keys SET cap=150000 WHERE id='k1'`);
  assert.equal((await reserve('h1')).result, 'ok');
  assert.equal((await reserve('h2')).result, 'key_limit_reached'); // hold counts, not just spend
  await fresh();
  await q(`UPDATE api_keys SET daily_cap=150000 WHERE id='k1'`);
  assert.equal((await reserve('h1')).result, 'ok');
  assert.equal((await reserve('h2')).result, 'key_daily_cap_reached');
  await fresh();
  assert.equal((await reserve('h1', { accountCap: 150000 })).result, 'ok');
  assert.equal((await reserve('h2', { accountCap: 150000 })).result, 'account_daily_cap_reached');

  // Sub-agent with a generous own cap is still bound by its parent, and its
  // spend counts against the parent and the account.
  await fresh();
  await agent('root', { budget: 500000, daily: 150000 });
  await agent('sub', { parent: 'root', depth: 2, budget: 400000, daily: 900000 });
  await key('ks', 'sub');
  assert.equal((await reserve('h1', { agent: 'sub', key: 'ks' })).result, 'ok');
  assert.equal((await reserve('h2', { agent: 'sub', key: 'ks' })).result, 'daily_cap_reached');
  assert.equal(n((await row('agents', 'root')).daily_used), 100000);
  assert.equal(n((await user()).daily_used), 100000);
  assert.equal(n((await user()).balance), 1000000); // agent money, not account money
  // Account cap also binds agent spend.
  assert.equal((await reserve('h3', { agent: 'sub', key: 'ks', amount: 1000, accountCap: 100500 })).result,
    'account_daily_cap_reached');
});

test('pause, revoke and expiry stop calls in the database', { skip }, async () => {
  await fresh();
  await agent('root', { budget: 500000 });
  await agent('sub', { parent: 'root', depth: 2, budget: 400000 });
  await key('ks', 'sub');
  await q(`UPDATE agents SET status='paused' WHERE id='root'`);
  assert.equal((await reserve('h1', { agent: 'sub', key: 'ks' })).result, 'agent_paused'); // parent pause = subtree pause
  await q(`UPDATE agents SET status='active' WHERE id='root'`);
  await q(`UPDATE users SET status='paused' WHERE id='u1'`);
  assert.equal((await reserve('h2', { agent: 'sub', key: 'ks' })).result, 'account_paused');
  assert.equal((await reserve('h3')).result, 'account_paused');
  await q(`UPDATE users SET status='active' WHERE id='u1'`);
  await q(`UPDATE api_keys SET status='paused' WHERE id='k1'`);
  assert.equal((await reserve('h4')).result, 'key_paused');
  await q(`UPDATE api_keys SET status='revoked', revoked_at=now() WHERE id='k1'`);
  assert.equal((await reserve('h5')).result, 'key_revoked');
  await q(`UPDATE api_keys SET status='active', expires_at=now()-interval '1 minute' WHERE id='k1'`);
  assert.equal((await reserve('h6')).result, 'key_expired');
  assert.equal(n((await user()).balance), 1000000); // nothing was held by any refusal
});

test('loop breaker counts inside the reservation, refunded tries excluded', { skip }, async () => {
  await fresh();
  for (let i = 0; i < 3; i++) {
    assert.equal((await reserve('h' + i, { prompt: 'same-step', amount: 1000, loop: 3 })).result, 'ok');
  }
  assert.equal((await reserve('h3', { prompt: 'same-step', amount: 1000, loop: 3 })).result, 'loop_detected');
  assert.equal((await reserve('h4', { prompt: 'other-step', amount: 1000, loop: 3 })).result, 'ok');
  await one(`SELECT velta_release('h0','upstream_error') AS ok`);
  assert.equal((await reserve('h5', { prompt: 'same-step', amount: 1000, loop: 3 })).result, 'ok');
});

test('settlement charges actual, returns excess up the chain, writes receipt once', { skip }, async () => {
  await fresh();
  await agent('root', { budget: 500000, daily: 500000 });
  await agent('sub', { parent: 'root', depth: 2, budget: 400000, daily: 400000 });
  await key('ks', 'sub');
  assert.equal((await reserve('h1', { agent: 'sub', key: 'ks', amount: 100000 })).result, 'ok');
  assert.equal(n((await row('agents', 'sub')).budget), 300000);
  const settle = (cost) => one(`SELECT velta_settle('h1','r1','ks','test/model','fast',10,5,$1) AS ok`, [cost]);
  assert.equal((await settle(100001)).ok, false); // never more than the hold
  assert.equal((await settle(25000)).ok, true);
  assert.equal((await settle(25000)).ok, false); // never twice
  const sub = await row('agents', 'sub'), root = await row('agents', 'root');
  assert.equal(n(sub.budget), 375000);
  assert.equal(n(sub.spent), 25000);
  assert.equal(n(sub.daily_used), 25000);
  assert.equal(n(root.daily_used), 25000);
  assert.equal(n(root.budget), 500000);
  assert.equal(n((await user()).daily_used), 25000);
  assert.equal(n((await one(`SELECT count(*)::int AS c FROM receipts`)).c), 1);
  assert.equal(n((await one(`SELECT amount FROM ledger WHERE kind='usage'`)).amount), -25000);
  // Full refund path.
  assert.equal((await reserve('h2', { agent: 'sub', key: 'ks', amount: 50000 })).result, 'ok');
  assert.equal((await one(`SELECT velta_release('h2','upstream_error') AS ok`)).ok, true);
  assert.equal((await one(`SELECT velta_release('h2','again') AS ok`)).ok, false);
  assert.equal(n((await row('agents', 'sub')).budget), 375000);
  assert.equal(n((await row('agents', 'root')).daily_used), 25000);
});

test('idempotency: same key and request is never held twice', { skip }, async () => {
  await fresh();
  assert.equal((await reserve('h1', { idem: 'idem-1' })).result, 'ok');
  const dup = await reserve('h2', { idem: 'idem-1', request: 'r-h1', prompt: 'p-h1' });
  assert.equal(dup.result, 'duplicate');
  assert.equal(dup.request_hash_matches, true);
  assert.equal((await reserve('h3', { idem: 'idem-1', request: 'different' })).request_hash_matches, false);
  assert.equal(n((await user()).balance), 900000);
});

test('sub-agent budget is carved from the parent, never the account', { skip }, async () => {
  await fresh();
  await agent('root', {});
  await agent('sub', { parent: 'root', depth: 2 });
  const move = (a, amount, dir) => one(`SELECT velta_move_agent_budget('u1',$1,$2,$3,'move') AS r`, [a, amount, dir]);
  assert.equal((await move('sub', 100000, 'fund')).r, 'insufficient_funds'); // parent is empty
  assert.equal((await move('root', 600000, 'fund')).r, 'ok');
  assert.equal(n((await user()).balance), 400000);
  assert.equal((await move('sub', 250000, 'fund')).r, 'ok');
  assert.equal(n((await user()).balance), 400000); // unchanged: parent paid
  assert.equal(n((await row('agents', 'root')).budget), 350000);
  assert.equal((await move('sub', 999999, 'fund')).r, 'insufficient_funds');
  assert.equal((await move('sub', 50000, 'withdraw')).r, 'ok');
  assert.equal(n((await row('agents', 'root')).budget), 400000);
  assert.equal(n((await user()).balance), 400000);
  assert.equal((await move('root', 400000, 'withdraw')).r, 'ok');
  assert.equal(n((await user()).balance), 800000);
  // Someone else's agent is simply not found.
  assert.equal((await one(`SELECT velta_move_agent_budget('intruder','sub',1,'withdraw','x') AS r`)).r, 'not_found');
});

test('closing an agent refuses children and in-flight calls, revokes keys', { skip }, async () => {
  await fresh();
  await agent('root', { budget: 100000 });
  await agent('sub', { parent: 'root', depth: 2, budget: 80000 });
  await key('ks', 'sub');
  const close = (a) => one(`SELECT velta_close_agent('u1',$1) AS r`, [a]);
  assert.equal((await close('root')).r, 'has_children');
  assert.equal((await reserve('h1', { agent: 'sub', key: 'ks', amount: 10000 })).result, 'ok');
  assert.equal((await close('sub')).r, 'request_in_progress');
  await one(`SELECT velta_release('h1','done') AS ok`);
  assert.equal((await close('sub')).r, 'ok');
  assert.equal(n((await row('agents', 'root')).budget), 180000); // budget back to parent
  assert.equal((await row('api_keys', 'ks')).status, 'revoked'); // not paused onto the account
  assert.equal((await close('root')).r, 'ok');
  assert.equal(n((await user()).balance), 1180000);
});

// End to end: meteredCompletion (the real HTTP-layer code) on this database,
// with the same store queries lib/core.js issues.
function dbStore() {
  return {
    async rateLimit(bucket, limit, seconds) {
      const r = await one(
        `INSERT INTO rate_limits(bucket, window_start, count)
         VALUES($1, to_timestamp(floor(extract(epoch FROM now()) / $2) * $2), 1)
         ON CONFLICT(bucket, window_start) DO UPDATE SET count = rate_limits.count + 1
         RETURNING count, GREATEST(1, ceil(extract(epoch FROM (window_start + ($2 * interval '1 second') - now()))))::int AS retry_after`,
        [bucket, seconds]);
      return { allowed: n(r.count) <= limit, count: n(r.count), retryAfter: n(r.retry_after) };
    },
    async loopCount(keyId, promptHash) {
      return n((await one(`SELECT count(*)::int AS n FROM reservations
        WHERE key_id=$1 AND prompt_hash=$2 AND status <> 'refunded'
        AND created_at > now() - interval '10 minutes'`, [keyId, promptHash])).n);
    },
    async reserve(a) {
      const r = await one(`SELECT * FROM velta_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [a.id, a.userId, a.agentId, a.keyId, a.amount, a.promptHash, a.requestHash, a.idempotencyHash, 5000000, 20]);
      return r.result === 'ok' ? { ok: true } : {
        ok: false, code: r.result, status: r.existing_status,
        requestHashMatches: r.request_hash_matches, receiptId: r.existing_receipt,
      };
    },
    refund: async (id, reason) => !!(await one(`SELECT velta_release($1,$2) AS ok`, [id, reason])).ok,
    settle: async (a) => !!(await one(
      `SELECT velta_settle($1,$2,$3,$4,$5,$6,$7,$8) AS ok`,
      [a.reservationId, a.receiptId, a.keyName, a.model, a.tier, a.tokensIn, a.tokensOut, a.cost])).ok,
  };
}
const allowed = ['test/model'];
const catalog = [{ id: 'test/model', name: 'Test', context_length: 100000, pricing: { prompt: 0.000001, completion: 0.00001, request: 0 } }];
let seq = 0;
const call = (over = {}) => meteredCompletion({
  user: { id: 'u1' }, key: { id: 'k1', name: 'main', agent_id: null },
  body: { model: 'test/model', messages: [{ role: 'user', content: 'hello ' + (++seq) }], max_tokens: 100 },
  store: dbStore(), catalog, allowed, tiers: { fast: allowed, mid: allowed, top: allowed },
  makeId: (p) => p + (++seq) + Math.random().toString(36).slice(2, 8),
  limits: { keyPerMinute: 100, userPerMinute: 100, loopLimit: 20, maxRequestMicro: 2000000 },
  fetchUpstream: async () => ({ ok: true, status: 200, data: { model: 'test/model', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 } } }),
  ...over,
});

test('end to end: parallel calls cannot overspend, failures refund in full', { skip }, async () => {
  await fresh();
  await q(`UPDATE users SET balance=5000 WHERE id='u1'`); // covers one hold, not two
  const slow = async () => {
    await new Promise((r) => setTimeout(r, 30));
    return { ok: true, status: 200, data: { model: 'test/model', choices: [{}], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.0001 } } };
  };
  const rs = await Promise.allSettled([call({ fetchUpstream: slow }), call({ fetchUpstream: slow }), call({ fetchUpstream: slow })]);
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok(rs.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'insufficient_balance'));
  assert.equal(n((await user()).balance), 5000 - 108);
  assert.equal(n((await one(`SELECT count(*)::int AS c FROM receipts`)).c), 1);
  assert.equal(n((await row('api_keys', 'k1')).reserved), 0);

  await fresh();
  await assert.rejects(call({ fetchUpstream: async () => ({ ok: false, status: 502, message: 'down' }) }), /no charge/);
  // A model outside the allowlist is refunded, never settled.
  await assert.rejects(
    call({ fetchUpstream: async () => ({ ok: true, status: 200, data: { model: 'other/model', choices: [{}], usage: { cost: 0.001 } } }) }),
    (e) => e.code === 'upstream_model_mismatch');
  assert.equal(n((await user()).balance), 1000000);
  assert.equal(n((await user()).daily_used), 0);
  assert.equal(n((await one(`SELECT count(*)::int AS c FROM receipts`)).c), 0);
});

test('end to end: sub-agent key spends its own budget under every limit', { skip }, async () => {
  await fresh();
  await agent('root', { budget: 500000, daily: 500000 });
  await agent('sub', { parent: 'root', depth: 2, budget: 100000, daily: 100000 });
  await key('ks', 'sub');
  const r = await call({ key: { id: 'ks', name: 'sub', agent_id: 'sub' } });
  assert.equal(r.data.velta.cost_usd, 0.000108);
  assert.equal(n((await row('agents', 'sub')).budget), 100000 - 108);
  assert.equal(n((await user()).balance), 1000000);
  await q(`UPDATE agents SET status='paused' WHERE id='root'`);
  await assert.rejects(call({ key: { id: 'ks', name: 'sub', agent_id: 'sub' } }), (e) => e.code === 'agent_paused');
  await db.close();
});

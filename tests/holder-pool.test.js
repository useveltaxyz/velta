import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { holderPoolConfig, equalShare, poolDay, HOLDER_POOL_NOTE } from '../lib/holder-pool.js';

const ON = { VELTA_HOLDER_TIER: '1', VELTA_PAID_MODELS: '1', VELTA_UPSTREAM_FUNDED: '1' };

test('holder pool: off unless a pool, the holder tier and paid models are all on; capped at $100', () => {
  assert.equal(holderPoolConfig({}).enabled, false);
  assert.equal(holderPoolConfig({ VELTA_HOLDER_POOL_USD: '1' }).enabled, false);
  assert.equal(holderPoolConfig({ ...ON, VELTA_HOLDER_POOL_USD: '0' }).enabled, false);
  assert.equal(holderPoolConfig({ ...ON, VELTA_HOLDER_POOL_USD: 'x' }).enabled, false);
  assert.deepEqual(holderPoolConfig({ ...ON, VELTA_HOLDER_POOL_USD: '1' }), { enabled: true, poolMicro: 1000000 });
  assert.equal(holderPoolConfig({ ...ON, VELTA_HOLDER_POOL_USD: '5000' }).poolMicro, 100000000);
  assert.equal(holderPoolConfig({ ...ON, VELTA_PAID_MODELS: '0', VELTA_HOLDER_POOL_USD: '1' }).enabled, false);
});

test('holder pool: equal shares never add up to more than the pool', () => {
  assert.equal(equalShare(1000000, 0), 0);
  assert.equal(equalShare(1000000, 1), 1000000);
  assert.equal(equalShare(1000000, 3), 333333);
  for (const n of [1, 2, 3, 7, 13, 999]) assert.ok(equalShare(1000000, n) * n <= 1000000);
  assert.equal(poolDay('2026-12-20T19:00:00Z').toISOString(), '2026-12-20T00:00:00.000Z');
});

test('holder pool: credits only, no cash, not revenue; day list is fixed once and claims are single-use', () => {
  assert.match(HOLDER_POOL_NOTE, /no cash value/);
  assert.match(HOLDER_POOL_NOTE, /not a share of revenue/);
  const core = readFileSync(new URL('../lib/core.js', import.meta.url), 'utf8');
  assert.match(core, /ON CONFLICT \(day\) DO NOTHING RETURNING day/);
  assert.match(core, /claimed_at IS NULL RETURNING user_id/);
  assert.match(core, /'holderpool:' \+/);
  const page = readFileSync(new URL('../app/app/page.jsx', import.meta.url), 'utf8');
  assert.match(page, /'\/api\/holder\/pool', 'POST'/);
  assert.match(page, /no cash value, no withdrawal, not a share of revenue/);
  assert.doesNotMatch(page, /yield|apy|dividend|profit/i);
});

test('holder reserve: off by default, needs the holder tier and paid models, capped', async () => {
  const { holderReserveConfig } = await import('../lib/holder-pool.js');
  const { configStatus } = await import('../lib/policy.js');
  const on = { VELTA_HOLDER_TIER: '1', VELTA_PAID_MODELS: '1', VELTA_UPSTREAM_FUNDED: '1' };
  assert.deepEqual(holderReserveConfig({}), { enabled: false, reserveMicro: 0 });
  assert.equal(holderReserveConfig({ VELTA_HOLDER_RESERVE_USD: '1' }).enabled, false);
  assert.equal(holderReserveConfig({ ...on, VELTA_HOLDER_RESERVE_USD: '0' }).enabled, false);
  assert.deepEqual(holderReserveConfig({ ...on, VELTA_HOLDER_RESERVE_USD: '1.5' }), { enabled: true, reserveMicro: 1500000 });
  assert.equal(holderReserveConfig({ ...on, VELTA_HOLDER_RESERVE_USD: '5000' }).reserveMicro, 100 * 1e6);
  assert.equal(holderReserveConfig({ ...on, VELTA_HOLDER_RESERVE_USD: 'abc' }).enabled, false);
  assert.equal(configStatus({ ...on, VELTA_HOLDER_RESERVE_USD: '1' }).holderReserveUsdPerDay, 1);
  assert.equal(configStatus({}).holderReserveUsdPerDay, 0);
});

test('holder reserve: only used after the general pool refuses, only for active holders', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../lib/core.js', import.meta.url), 'utf8');
  const sp = src.slice(src.indexOf('async sponsor('), src.indexOf('async refund('));
  const general = sp.indexOf("'sponsor:day'"), reserve = sp.indexOf("'sponsor:holder:day'");
  assert.ok(general > 0 && reserve > general, 'reserve bucket comes after the general pool');
  assert.ok(sp.indexOf('if (!p)') < reserve, 'reserve only inside the used-up branch');
  assert.ok(sp.slice(0, reserve).includes('holderDailyLimit'), 'holder status checked before the reserve');
  assert.match(sp, /sponsored_pool_used_up/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMarketplace, marketplace, MARKETPLACE_ENABLED } from '../lib/marketplace.js';

// Enabled instances exist only in this in-memory test file.
const fresh = () => {
  const m = createMarketplace({ enabled: true, operatorId: 'operator', feeBps: 0 });
  m.seedBalance('buyer', 1_000_000);
  m.createListing({ id: 'tool1', sellerId: 'seller', title: 'Weather', priceMicro: 10_000 });
  return m;
};

test('hard disabled by default: flag false, every entry point refuses, env cannot enable', async () => {
  assert.equal(MARKETPLACE_ENABLED, false);
  process.env.VELTA_MARKETPLACE_ENABLED = '1';
  assert.throws(() => marketplace.createListing({ id: 'x', sellerId: 's', title: 't', priceMicro: 1 }), /disabled/);
  assert.throws(() => marketplace.seedBalance('a', 1), /disabled/);
  await assert.rejects(() => marketplace.callTool({ buyerId: 'b', listingId: 'x', idempotencyKey: 'key-1234', execute: async () => 1 }), /disabled/);
  assert.equal(createMarketplace({ operatorId: 'o' }).enabled, false);
  delete process.env.VELTA_MARKETPLACE_ENABLED;
});

test('settled call pays seller in full: no fee, buyer charged once', async () => {
  const m = fresh();
  const r = await m.callTool({ buyerId: 'buyer', listingId: 'tool1', idempotencyKey: 'call-0001', execute: async () => 'sunny' });
  assert.equal(r.status, 'settled'); assert.equal(r.feeMicro, 0); assert.equal(r.result, 'sunny');
  assert.equal(m.balanceOf('buyer'), 990_000);
  assert.equal(m.balanceOf('seller'), 10_000);
  assert.equal(m.balanceOf('operator'), 0);
});

test('idempotent replay never re-charges or re-runs; key reuse elsewhere is 409', async () => {
  const m = fresh(); let runs = 0;
  const call = () => m.callTool({ buyerId: 'buyer', listingId: 'tool1', idempotencyKey: 'call-0002', execute: async () => ++runs });
  await call(); const again = await call();
  assert.equal(again.replayed, true); assert.equal(runs, 1); assert.equal(m.balanceOf('buyer'), 990_000);
  m.createListing({ id: 'tool2', sellerId: 'seller', kind: 'agent', title: 'Agent', priceMicro: 5_000 });
  await assert.rejects(() => m.callTool({ buyerId: 'buyer', listingId: 'tool2', idempotencyKey: 'call-0002', execute: async () => 1 }),
    (e) => e.status === 409);
});

test('concurrent duplicate joins one execution', async () => {
  const m = fresh(); let runs = 0;
  const call = () => m.callTool({ buyerId: 'buyer', listingId: 'tool1', idempotencyKey: 'call-0003', execute: async () => { runs++; await new Promise((r) => setTimeout(r, 10)); return runs; } });
  const [a, b] = await Promise.all([call(), call()]);
  assert.equal(runs, 1); assert.equal(a.status, b.status); assert.equal(m.balanceOf('buyer'), 990_000);
});

test('tool failure refunds in full, pays nobody, replay stays refunded', async () => {
  const m = fresh();
  const r = await m.callTool({ buyerId: 'buyer', listingId: 'tool1', idempotencyKey: 'call-0004', execute: async () => { throw new Error('upstream secret detail'); } });
  assert.equal(r.status, 'refunded'); assert.equal(r.error, 'tool_failed'); // no upstream detail leaked
  assert.equal(m.balanceOf('buyer'), 1_000_000);
  assert.equal(m.balanceOf('seller'), 0); assert.equal(m.balanceOf('operator'), 0);
  const again = await m.callTool({ buyerId: 'buyer', listingId: 'tool1', idempotencyKey: 'call-0004', execute: async () => 'x' });
  assert.equal(again.status, 'refunded'); assert.equal(again.replayed, true);
});

test('guards: insufficient, paused, self-purchase, unknown, bad price/fee', async () => {
  const m = fresh();
  await assert.rejects(() => m.callTool({ buyerId: 'poor', listingId: 'tool1', idempotencyKey: 'call-0005', execute: async () => 1 }), (e) => e.status === 402);
  await assert.rejects(() => m.callTool({ buyerId: 'seller', listingId: 'tool1', idempotencyKey: 'call-0006', execute: async () => 1 }), /own listing/);
  await assert.rejects(() => m.callTool({ buyerId: 'buyer', listingId: 'nope', idempotencyKey: 'call-0007', execute: async () => 1 }), (e) => e.status === 404);
  m.setListingStatus('tool1', 'seller', 'paused');
  await assert.rejects(() => m.callTool({ buyerId: 'buyer', listingId: 'tool1', idempotencyKey: 'call-0008', execute: async () => 1 }), /paused/);
  assert.throws(() => m.setListingStatus('tool1', 'buyer', 'active'), /only the seller/);
  assert.throws(() => m.createListing({ id: 't2', sellerId: 's', title: 'x', priceMicro: 0 }));
  assert.throws(() => m.createListing({ id: 'tool1', sellerId: 's', title: 'x', priceMicro: 1 }), /already exists/);
  assert.throws(() => createMarketplace({ enabled: true, feeBps: 1 }));
  assert.equal(m.balanceOf('buyer'), 1_000_000); // no guard path moved money
});

test('no fee on odd prices; ledger conserves total', async () => {
  const m = fresh();
  m.createListing({ id: 'cheap', sellerId: 'seller', title: 'Cheap', priceMicro: 101 });
  const r = await m.callTool({ buyerId: 'buyer', listingId: 'cheap', idempotencyKey: 'call-0009', execute: async () => 1 });
  assert.equal(r.feeMicro, 0); // Velta takes no fee
  assert.equal(m.balanceOf('buyer') + m.balanceOf('seller') + m.balanceOf('operator'), 1_000_000);
});

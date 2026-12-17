import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPayments, payments, PAYMENTS_ENABLED, accounts } from '../lib/payments.js';
import { createDepositWatcher, depositWatcher, evaluateDepositLog, USDG, DEPOSITS_ENABLED } from '../lib/payments-deposits.js';
import { createX402, x402, X402_ENABLED } from '../lib/payments-x402.js';
import { stripeAdapter, STRIPE_ENABLED } from '../lib/payments-stripe.js';

// Enabled instances exist only in this in-memory test file.
let clock = 1_700_000_000_000;
const fresh = (opts = {}) => createPayments({ enabled: true, feeBps: 0, now: () => clock, ...opts });
const fund = (p, userId, micro, key = `dep-${userId}-0001`) =>
  p.creditConfirmedDeposit({ userId, amountMicro: micro, sourceRef: `4663:0x${'a'.repeat(64)}:0`, idempotencyKey: key });

test('hard disabled by default: flags false, every rail refuses, env cannot enable', () => {
  assert.deepEqual([PAYMENTS_ENABLED, DEPOSITS_ENABLED, X402_ENABLED, STRIPE_ENABLED], [false, false, false, false]);
  process.env.VELTA_PAYMENTS_ENABLED = '1'; process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
  assert.throws(() => payments.transfer({ fromUserId: 'a', toUserId: 'b', amountMicro: 1, idempotencyKey: 'key-1234' }), /disabled/);
  assert.throws(() => payments.reserve({ userId: 'a', amountMicro: 1, idempotencyKey: 'key-1234' }), /disabled/);
  assert.throws(() => payments.creditConfirmedDeposit({ userId: 'a', amountMicro: 1, sourceRef: '4663:0xabc:0', idempotencyKey: 'key-1234' }), /disabled/);
  assert.throws(() => depositWatcher.observe([], { headBlock: 1 }), /disabled/);
  assert.throws(() => x402.buildChallenge({}), /disabled/);
  assert.throws(() => stripeAdapter.createCheckoutSession(), (e) => e.code === 'stripe_disabled');
  assert.throws(() => stripeAdapter.handleWebhook(), /disabled/);
  assert.throws(() => stripeAdapter.refund(), /disabled/);
  assert.equal(createPayments().enabled, false);
  delete process.env.VELTA_PAYMENTS_ENABLED; delete process.env.STRIPE_SECRET_KEY;
});

test('double entry: every transaction sums to zero, ledger verifies from journal alone', () => {
  const p = fresh();
  fund(p, 'alice', 10_000_000);
  const r = p.reserve({ userId: 'alice', amountMicro: 2_000_000, idempotencyKey: 'res-0001' });
  p.settleReservation({ reservationId: r.id, actualMicro: 1_250_000 });
  p.transfer({ fromUserId: 'alice', toUserId: 'bob', amountMicro: 3_000_000, idempotencyKey: 'pay-0001' });
  const s = p.marketplaceSale({ buyerId: 'bob', sellerId: 'carol', listingId: 'tool1', priceMicro: 1_000_001, idempotencyKey: 'sale-0001' });
  for (const tx of p.journal()) assert.equal(tx.entries.reduce((a, e) => a + e.amountMicro, 0), 0, tx.kind);
  assert.equal(p.verifyLedger().ok, true);
  assert.equal(s.feeMicro, 0); // Velta takes no fee
  assert.equal(s.sellerMicro + s.feeMicro, 1_000_001);
  assert.equal(p.balanceOf(accounts.externalDeposits), -10_000_000);
});

test('reservation: hold, settle below hold refunds excess, one terminal outcome', () => {
  const p = fresh(); fund(p, 'alice', 5_000_000);
  const r = p.reserve({ userId: 'alice', amountMicro: 2_000_000, idempotencyKey: 'res-0002' });
  assert.deepEqual([p.balancesOf('alice').availableMicro, p.balancesOf('alice').heldMicro], [3_000_000, 2_000_000]);
  const done = p.settleReservation({ reservationId: r.id, actualMicro: 500_000 });
  assert.equal(done.refundedMicro, 1_500_000);
  assert.equal(p.balancesOf('alice').availableMicro, 4_500_000);
  assert.equal(p.balanceOf(accounts.operatorRevenue), 500_000);
  assert.equal(p.settleReservation({ reservationId: r.id, actualMicro: 500_000 }).replayed, true);
  assert.throws(() => p.settleReservation({ reservationId: r.id, actualMicro: 600_000 }), (e) => e.status === 409);
  assert.throws(() => p.releaseReservation({ reservationId: r.id }), (e) => e.status === 409);
});

test('reservation guards: over-hold settle, insufficient, expiry releases stranded holds', () => {
  const p = fresh(); fund(p, 'alice', 1_000_000);
  assert.throws(() => p.reserve({ userId: 'alice', amountMicro: 1_000_001, idempotencyKey: 'res-0003' }), (e) => e.status === 402);
  const r = p.reserve({ userId: 'alice', amountMicro: 400_000, idempotencyKey: 'res-0004' });
  assert.throws(() => p.settleReservation({ reservationId: r.id, actualMicro: 400_001 }), /exceeds/);
  assert.equal(p.balancesOf('alice').heldMicro, 400_000); // refused settle moved nothing
  assert.deepEqual(p.expireReservations({ ttlMs: 900_000, at: clock + 899_999 }), []);
  assert.deepEqual(p.expireReservations({ ttlMs: 900_000, at: clock + 900_000 }), [r.id]);
  assert.equal(p.balancesOf('alice').availableMicro, 1_000_000);
  assert.equal(p.releaseReservation({ reservationId: r.id }).replayed, true);
});

test('settle at exactly zero and exactly the hold both balance', () => {
  const p = fresh(); fund(p, 'alice', 1_000_000);
  const a = p.reserve({ userId: 'alice', amountMicro: 300_000, idempotencyKey: 'res-0005' });
  p.settleReservation({ reservationId: a.id, actualMicro: 0 });
  const b = p.reserve({ userId: 'alice', amountMicro: 300_000, idempotencyKey: 'res-0006' });
  p.settleReservation({ reservationId: b.id, actualMicro: 300_000 });
  assert.equal(p.balancesOf('alice').availableMicro, 700_000);
  assert.equal(p.verifyLedger().ok, true);
});

test('idempotency: replay never re-moves money, different params 409, failed attempt retryable', () => {
  const p = fresh(); fund(p, 'alice', 2_000_000);
  const first = p.transfer({ fromUserId: 'alice', toUserId: 'bob', amountMicro: 700_000, idempotencyKey: 'pay-0002' });
  const again = p.transfer({ fromUserId: 'alice', toUserId: 'bob', amountMicro: 700_000, idempotencyKey: 'pay-0002' });
  assert.equal(again.replayed, true); assert.equal(again.journalSeq, first.journalSeq);
  assert.equal(p.balancesOf('bob').availableMicro, 700_000);
  assert.throws(() => p.transfer({ fromUserId: 'alice', toUserId: 'bob', amountMicro: 700_001, idempotencyKey: 'pay-0002' }), (e) => e.status === 409);
  assert.throws(() => p.transfer({ fromUserId: 'alice', toUserId: 'carol', amountMicro: 700_000, idempotencyKey: 'pay-0002' }), (e) => e.status === 409);
  // a failed (insufficient) attempt is not stored, so the same key works after funding
  assert.throws(() => p.transfer({ fromUserId: 'bob', toUserId: 'carol', amountMicro: 900_000, idempotencyKey: 'pay-0003' }), (e) => e.status === 402);
  fund(p, 'bob', 500_000, 'dep-bob-0002');
  assert.equal(p.transfer({ fromUserId: 'bob', toUserId: 'carol', amountMicro: 900_000, idempotencyKey: 'pay-0003' }).status, 'sent');
  // deposit replay with the same event never double-credits
  fund(p, 'alice', 2_000_000); assert.equal(p.balancesOf('alice').availableMicro, 1_300_000);
});

test('overspend: concurrent-style reserves and transfers can never exceed the balance', async () => {
  const p = fresh(); fund(p, 'alice', 1_000_000);
  // Operations are synchronous, so Promise.all callers serialize inside one
  // process; cross-instance safety is the SQL row locks, not this harness.
  const attempts = await Promise.allSettled(Array.from({ length: 10 }, (_, i) =>
    Promise.resolve().then(() => p.reserve({ userId: 'alice', amountMicro: 300_000, idempotencyKey: `res-race-${i}` }))));
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 3);
  assert.equal(p.balancesOf('alice').availableMicro, 100_000);
  const pays = await Promise.allSettled(Array.from({ length: 5 }, (_, i) =>
    Promise.resolve().then(() => p.transfer({ fromUserId: 'alice', toUserId: 'bob', amountMicro: 60_000, idempotencyKey: `pay-race-${i}` }))));
  assert.equal(pays.filter((a) => a.status === 'fulfilled').length, 1);
  assert.ok(p.balancesOf('alice').availableMicro >= 0);
  assert.equal(p.verifyLedger().ok, true);
});

test('Velta Pay guards: self, cap, floats, bad ids move nothing', () => {
  const p = fresh(); fund(p, 'alice', 200_000_000);
  assert.throws(() => p.transfer({ fromUserId: 'alice', toUserId: 'alice', amountMicro: 1, idempotencyKey: 'pay-0004' }), /yourself/);
  assert.throws(() => p.transfer({ fromUserId: 'alice', toUserId: 'bob', amountMicro: 100_000_001, idempotencyKey: 'pay-0005' }), /cap/);
  assert.throws(() => p.transfer({ fromUserId: 'alice', toUserId: 'bob', amountMicro: 1.5, idempotencyKey: 'pay-0006' }), /integer/);
  assert.throws(() => p.transfer({ fromUserId: 'alice', toUserId: 'bob', amountMicro: -5, idempotencyKey: 'pay-0007' }));
  assert.throws(() => p.transfer({ fromUserId: 'alice', toUserId: 'b ob', amountMicro: 1, idempotencyKey: 'pay-0008' }));
  assert.equal(p.journal().length, 1); // only the funding deposit
});

test('marketplace: earnings hold matures, refund returns full price, blocked after payout', () => {
  const p = fresh(); fund(p, 'buyer', 10_000_000);
  const s = p.marketplaceSale({ buyerId: 'buyer', sellerId: 'seller', listingId: 'tool1', priceMicro: 2_000_000, idempotencyKey: 'sale-0002', holdMs: 86_400_000 });
  assert.equal(p.balancesOf('seller').payablePendingMicro, 2_000_000);
  assert.throws(() => p.requestPayout({ sellerId: 'seller', amountMicro: 1_000_000, idempotencyKey: 'po-00001', destinationRef: 'dest-1' }), (e) => e.status === 402);
  assert.deepEqual(p.releaseMaturedEarnings({ at: clock + 86_399_999 }), []);
  assert.deepEqual(p.releaseMaturedEarnings({ at: clock + 86_400_000 }), [s.id]);
  assert.equal(p.balancesOf('seller').payableMicro, 2_000_000);

  const s2 = p.marketplaceSale({ buyerId: 'buyer', sellerId: 'seller', listingId: 'tool1', priceMicro: 1_000_000, idempotencyKey: 'sale-0003' });
  p.refundMarketplaceSale({ saleId: s2.id });
  assert.equal(p.balancesOf('buyer').availableMicro, 8_000_000);
  assert.equal(p.balanceOf(accounts.operatorRevenue), 0); // Velta takes no fee
  assert.equal(p.refundMarketplaceSale({ saleId: s2.id }).replayed, true);

  const po = p.requestPayout({ sellerId: 'seller', amountMicro: 2_000_000, idempotencyKey: 'po-00002', destinationRef: 'dest-1' });
  assert.throws(() => p.refundMarketplaceSale({ saleId: s.id }), (e) => e.code === 'refund_blocked');
  assert.equal(p.payoutQueue().length, 1);
  assert.equal(p.verifyLedger().ok, true);
  assert.equal(po.status, 'queued');
});

test('payout queue: minimum, cancel returns funds, sent needs external ref, no double-send', () => {
  const p = fresh(); fund(p, 'buyer', 10_000_000);
  p.marketplaceSale({ buyerId: 'buyer', sellerId: 'seller', listingId: 't', priceMicro: 5_000_000, idempotencyKey: 'sale-0004' });
  assert.throws(() => p.requestPayout({ sellerId: 'seller', amountMicro: 999_999, idempotencyKey: 'po-00003', destinationRef: 'dest-1' }), /minimum/);
  const po = p.requestPayout({ sellerId: 'seller', amountMicro: 2_000_000, idempotencyKey: 'po-00004', destinationRef: 'dest-1' });
  assert.equal(p.requestPayout({ sellerId: 'seller', amountMicro: 2_000_000, idempotencyKey: 'po-00004', destinationRef: 'dest-1' }).replayed, true);
  p.cancelPayout({ payoutId: po.id });
  assert.equal(p.balancesOf('seller').payableMicro, 5_000_000);
  const po2 = p.requestPayout({ sellerId: 'seller', amountMicro: 5_000_000, idempotencyKey: 'po-00005', destinationRef: 'dest-1' });
  assert.throws(() => p.recordPayoutSentByOperator({ payoutId: po2.id, externalRef: '' }), /required/);
  p.recordPayoutSentByOperator({ payoutId: po2.id, externalRef: `0x${'b'.repeat(64)}` });
  assert.equal(p.recordPayoutSentByOperator({ payoutId: po2.id, externalRef: `0x${'b'.repeat(64)}` }).replayed, true);
  assert.throws(() => p.recordPayoutSentByOperator({ payoutId: po2.id, externalRef: `0x${'c'.repeat(64)}` }), (e) => e.status === 409);
  assert.throws(() => p.cancelPayout({ payoutId: po2.id }), (e) => e.status === 409);
  assert.equal(p.verifyLedger().ok, true);
});

// --- USDG deposit detection (mock logs only; the address below is a test
// fixture, not a Velta deposit address — none exists) ---
const OURS = '0x1111111111111111111111111111111111111111';
const SENDER = '0x2222222222222222222222222222222222222222';
const topic = (a) => `0x${'0'.repeat(24)}${a.slice(2)}`;
const makeLog = (over = {}) => ({
  address: USDG.address,
  topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', topic(SENDER), topic(OURS)],
  data: `0x${(5_000_000n).toString(16).padStart(64, '0')}`,
  blockNumber: '0x3e8', // 1000
  blockHash: `0x${'d'.repeat(64)}`,
  transactionHash: `0x${'e'.repeat(64)}`,
  logIndex: '0x2',
  removed: false,
  ...over,
});
const ctx = { expectedTo: OURS, headBlock: 1019, minConfirmations: 20, canonicalBlockHash: `0x${'d'.repeat(64)}` };

test('deposit log: creditable only with confirmations + canonical hash; amount is micro', () => {
  const ok = evaluateDepositLog(makeLog(), ctx);
  assert.equal(ok.status, 'creditable');
  assert.equal(ok.event.amountMicro, 5_000_000); assert.equal(ok.event.confirmations, 20);
  assert.equal(evaluateDepositLog(makeLog(), { ...ctx, headBlock: 1018 }).reason, 'awaiting_confirmations');
  assert.equal(evaluateDepositLog(makeLog(), { ...ctx, canonicalBlockHash: null }).reason, 'canonical_hash_unknown');
  assert.equal(evaluateDepositLog(makeLog(), { ...ctx, canonicalBlockHash: `0x${'f'.repeat(64)}` }).status, 'reorged');
  assert.equal(evaluateDepositLog(makeLog({ removed: true }), ctx).status, 'reorged');
});

test('deposit log: foreign, malformed and dust logs are ignored, never guessed', () => {
  assert.equal(evaluateDepositLog(makeLog({ address: SENDER }), ctx).reason, 'wrong_token');
  assert.equal(evaluateDepositLog(makeLog(), { ...ctx, chainId: 1 }).reason, 'wrong_chain');
  assert.equal(evaluateDepositLog(makeLog({ topics: [makeLog().topics[0], topic(SENDER), topic(SENDER)] }), ctx).reason, 'not_ours');
  assert.equal(evaluateDepositLog(makeLog({ data: `0x${'0'.repeat(64)}` }), ctx).reason, 'zero_amount');
  assert.equal(evaluateDepositLog(makeLog({ data: '0x1234' }), ctx).reason, 'malformed_amount');
  assert.equal(evaluateDepositLog(makeLog(), { ...ctx, minAmountMicro: 5_000_001 }).reason, 'below_minimum');
  assert.throws(() => evaluateDepositLog(makeLog(), { headBlock: 1019 }), /no default deposit address/);
});

test('deposit watcher: dedupe, then a reorg of a credited deposit freezes everything', () => {
  const w = createDepositWatcher({ enabled: true, expectedTo: OURS, minConfirmations: 20 });
  const hashes = { 1000: `0x${'d'.repeat(64)}` };
  assert.equal(w.observe([makeLog()], { headBlock: 1019, canonicalHashes: hashes }).creditable.length, 1);
  assert.equal(w.observe([makeLog()], { headBlock: 1020, canonicalHashes: hashes }).creditable.length, 0); // dedupe
  const reorg = w.observe([makeLog({ removed: true })], { headBlock: 1021, canonicalHashes: hashes });
  assert.equal(reorg.reorged.length, 1); assert.equal(w.frozen, true);
  const other = makeLog({ transactionHash: `0x${'1'.repeat(64)}`, logIndex: '0x0' });
  const after = w.observe([other], { headBlock: 1021, canonicalHashes: hashes });
  assert.equal(after.creditable.length, 0); assert.equal(after.pending[0].reason, 'watcher_frozen');
  assert.throws(() => w.unfreezeByOperator({}), /operatorRef/);
  w.unfreezeByOperator({ operatorRef: 'checked-explorer-2026' });
  assert.equal(w.observe([other], { headBlock: 1021, canonicalHashes: hashes }).creditable.length, 1);
});

// --- x402 (spec v2 structure only; payTo/domain below are test fixtures) ---
test('x402 challenge matches spec v2 shape and refuses to guess payTo or domain', () => {
  const x = createX402({ enabled: true });
  const c = x.buildChallenge({
    resourceUrl: 'https://example.com/api/paid', amountMicro: 10_000,
    payTo: OURS, extra: { name: 'Global Dollar', version: 'TEST-ONLY' },
  });
  assert.equal(c.status, 402); assert.equal(c.body.x402Version, 2);
  assert.deepEqual(
    [c.requirements.scheme, c.requirements.network, c.requirements.amount, c.requirements.asset],
    ['exact', 'eip155:4663', '10000', USDG.address]);
  assert.deepEqual(JSON.parse(Buffer.from(c.headers['PAYMENT-REQUIRED'], 'base64').toString()), c.body);
  assert.throws(() => x.buildChallenge({ resourceUrl: 'https://example.com/a', amountMicro: 1, extra: { name: 'n', version: 'v' } }), /payTo/);
  assert.throws(() => x.buildChallenge({ resourceUrl: 'https://example.com/a', amountMicro: 1, payTo: OURS }), /EIP-712/);
  assert.throws(() => x.buildChallenge({ resourceUrl: 'http://example.com/a', amountMicro: 1, payTo: OURS, extra: { name: 'n', version: 'v' } }), /https/);
});

test('x402 payload: structure checked field by field, signature never claimed verified', () => {
  const x = createX402({ enabled: true });
  const { requirements } = x.buildChallenge({
    resourceUrl: 'https://example.com/api/paid', amountMicro: 10_000,
    payTo: OURS, extra: { name: 'Global Dollar', version: 'TEST-ONLY' }, maxTimeoutSeconds: 60,
  });
  const nowSeconds = 1_700_000_000;
  const payload = (over = {}) => ({
    x402Version: 2, accepted: { ...requirements },
    payload: {
      signature: `0x${'a'.repeat(130)}`,
      authorization: {
        from: SENDER, to: OURS, value: '10000',
        validAfter: String(nowSeconds - 10), validBefore: String(nowSeconds + 50),
        nonce: `0x${'9'.repeat(64)}`, ...over,
      },
    },
  });
  const ok = x.validatePaymentPayload(payload(), requirements, { nowSeconds });
  assert.equal(ok.structurallyValid, true);
  assert.equal(ok.signatureVerified, false); assert.equal(ok.settleable, false);
  assert.equal(x.validatePaymentPayload(payload({ value: '9999' }), requirements, { nowSeconds }).reason, 'wrong_amount');
  assert.equal(x.validatePaymentPayload(payload({ to: SENDER }), requirements, { nowSeconds }).reason, 'wrong_recipient');
  assert.equal(x.validatePaymentPayload(payload({ validBefore: String(nowSeconds - 1) }), requirements, { nowSeconds }).reason, 'expired');
  assert.equal(x.validatePaymentPayload({ ...payload(), x402Version: 1 }, requirements, { nowSeconds }).reason, 'wrong_version');
  const cheap = payload(); cheap.accepted = { ...requirements, amount: '1' };
  assert.equal(x.validatePaymentPayload(cheap, requirements, { nowSeconds }).reason, 'requirements_mismatch');
  x.markNonceUsed({ from: SENDER, nonce: `0x${'9'.repeat(64)}` });
  assert.equal(x.validatePaymentPayload(payload(), requirements, { nowSeconds }).reason, 'nonce_replay');
  assert.throws(() => x.markNonceUsed({ from: SENDER, nonce: `0x${'9'.repeat(64)}` }), (e) => e.status === 409);
});

test('SQL draft pins the same rules (file check only — never executed, no database)', () => {
  const sql = readFileSync(new URL('../lib/payments-schema.sql', import.meta.url), 'utf8');
  for (const needle of ['NEVER EXECUTED', 'PRIMARY KEY (scope, idempotency_key)', 'FOR UPDATE',
    'unbalanced_journal', 'PRIMARY KEY (chain_id, tx_hash, log_index)', 'pay_ledger_audit',
    "status <> 'sent' OR external_ref IS NOT NULL"]) {
    assert.ok(sql.includes(needle), needle);
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  vaultConfig, x402Config, createVaultChainClient, runMeteredCall,
  usdToMicro, microToUsdString, promptHash, modelHash, makeCallId, keyIdHash,
  checkDailyCap, createDailyCapTracker, createRateLimiter,
  encodePreChargeCalldata, encodeSettleCalldata, encodeRefundCalldata,
  encodeSetOperatorAllowanceCalldata, encodeReclaimExpiredCalldata,
  encodeCancelWithdrawNonceCalldata, encodeRevokeOperatorCalldata,
  encodeRevokeOperatorAllowanceCalldata,
  VAULT_SELECTORS, VAULT_SELECTORS_V1,
  VAULT_ABI_SIGNATURES, DEFAULT_DAILY_CAP_MICRO, HOLD_EXPIRY_SECONDS, handleX402Request,
} from '../lib/vault-ledger.js';
import { USDG } from '../lib/payments-deposits.js';
import { FEE } from '../lib/policy.js';
import { GET as x402GET, POST as x402POST } from '../app/api/v1/x402/route.js';

// Fixtures only. The operator-key value is a dummy string proving the
// module checks presence by name and never echoes the value.
const VAULT = '0x1111111111111111111111111111111111111111';
const USER = '0x2222222222222222222222222222222222222222';
const OTHER = '0x3333333333333333333333333333333333333333';
const OPERATOR_DUMMY = 'present-by-name-only-test-fixture';
const enabledEnv = {
  VELTA_VAULT_ENABLED: '1',
  VELTA_VAULT_ADDRESS: VAULT,
  VELTA_OPERATOR_KEY: OPERATOR_DUMMY,
};
const PINNED_VAULT = '0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248';
const OPERATOR = '0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6';
const x402Env = {
  VELTA_X402_ENABLED: '1',
  VELTA_X402_TEST_ENABLED: '1',
  VELTA_VAULT_ALLOWLIST: OPERATOR,
  VELTA_VAULT_ADDRESS: PINNED_VAULT,
  VELTA_X402_DOMAIN_NAME: 'Global Dollar',
  VELTA_X402_DOMAIN_VERSION: 'TEST-ONLY',
  APP_URL: 'https://example.com',
};

function mockChain(over = {}) {
  const calls = [];
  const chain = {
    broadcasts: true, // test double for a future reviewed signer; nothing sends
    async preCharge(a) { calls.push(['preCharge', a]); return { txHash: '0xpre' }; },
    async settle(a) { calls.push(['settle', a]); return { txHash: '0xsettle' }; },
    async refund(a) { calls.push(['refund', a]); return { txHash: '0xrefund' }; },
    ...over,
  };
  return { chain, calls };
}
const baseCall = (over = {}) => ({
  user: USER, keyId: 'key-1', estimateMicro: 500_000,
  env: enabledEnv, dailyCapTracker: createDailyCapTracker(), rateLimit: false,
  model: 'some/model', prompt: 'hello vault',
  execute: async () => ({ answer: 'hi', actualMicro: 320_000 }),
  ...over,
});

test('disabled by default: partial env never opens the gate, ops throw vault_disabled', async () => {
  for (const env of [
    {},
    { VELTA_VAULT_ENABLED: '1' },
    { VELTA_VAULT_ENABLED: '1', VELTA_VAULT_ADDRESS: VAULT },
    { VELTA_VAULT_ENABLED: '1', VELTA_VAULT_ADDRESS: VAULT, VELTA_OPERATOR_KEY: '  ' },
    { VELTA_VAULT_ENABLED: 'true', VELTA_VAULT_ADDRESS: VAULT, VELTA_OPERATOR_KEY: OPERATOR_DUMMY },
    { VELTA_VAULT_ENABLED: '1', VELTA_VAULT_ADDRESS: '0x0000000000000000000000000000000000000000', VELTA_OPERATOR_KEY: OPERATOR_DUMMY },
    { VELTA_VAULT_ENABLED: '1', VELTA_VAULT_ADDRESS: 'not-an-address', VELTA_OPERATOR_KEY: OPERATOR_DUMMY },
  ]) {
    assert.equal(vaultConfig(env).enabled, false, JSON.stringify(Object.keys(env)));
  }
  const cfg = vaultConfig(enabledEnv);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.operatorKeyPresent, true);
  assert.equal(cfg.signingWired, false);
  assert.equal(cfg.topupsEnabled, false);
  assert.equal(cfg.fee, 0);
  assert.equal(cfg.dailyCapPerUserMicro, cfg.dailyCapMicro);
  assert.equal(cfg.dailyCapScope, 'user');
  assert.equal(cfg.holdExpirySeconds, 3600);
  assert.ok(!JSON.stringify(cfg).includes(OPERATOR_DUMMY), 'operator key value must never be echoed');

  let executed = false;
  await assert.rejects(
    runMeteredCall(baseCall({ env: {}, execute: async () => { executed = true; } })),
    (e) => e.code === 'vault_disabled' && e.status === 403,
  );
  assert.equal(executed, false);
  const client = createVaultChainClient({});
  assert.equal(client.enabled, false);
  for (const m of ['preCharge', 'settle', 'refund', 'setOperatorAllowance', 'revokeOperatorAllowance', 'reclaimExpired', 'cancelWithdrawNonce', 'revokeOperator']) {
    assert.throws(() => client[m]({ user: USER, keyId: 'k', amountMicro: 1, callId: makeCallId() }),
      (e) => e.code === 'vault_disabled');
  }
  // A fabricated config object does not bypass the env gate.
  await assert.rejects(
    runMeteredCall(baseCall({ env: {}, config: { enabled: true } })),
    (e) => e.code === 'vault_disabled',
  );
});

test('usdToMicro is exact: string math, no float drift, strict grammar', () => {
  assert.equal(usdToMicro('0.1'), 100_000);
  assert.equal(usdToMicro('1.005'), 1_005_000);
  assert.equal(usdToMicro('10'), 10_000_000);
  assert.equal(usdToMicro('0.000001'), 1);
  assert.equal(usdToMicro('2.675'), 2_675_000);
  assert.equal(usdToMicro(0.1), 100_000);
  assert.equal(usdToMicro('0', { allowZero: true }), 0);
  assert.equal(microToUsdString(1_005_000), '1.005');
  assert.equal(microToUsdString(10_000_000), '10');
  for (const bad of ['0.0000001', '1e-3', '-1', '', '1,000', ' 1.5x', '.5', '0', 0.30000000000000004, NaN, null]) {
    assert.throws(() => usdToMicro(bad), (e) => e.code === 'bad_amount', String(bad));
  }
  assert.throws(() => usdToMicro('1001'), (e) => e.code === 'limit_too_high');
});

test('hashes: sha256 bytes32, deterministic, raw prompt never in output', async () => {
  const secret = 'my raw secret prompt text';
  const ph = promptHash(secret);
  assert.match(ph, /^0x[0-9a-f]{64}$/);
  assert.equal(ph, promptHash(secret));
  assert.notEqual(ph, promptHash(`${secret}!`));
  assert.equal(promptHash([{ role: 'user', content: 'hi' }]), promptHash([{ content: 'hi', role: 'user' }]));
  assert.match(modelHash('some/model'), /^0x[0-9a-f]{64}$/);
  assert.notEqual(modelHash('a'), modelHash('b'));
  assert.equal(makeCallId({ user: USER, keyId: 'k', idempotencyKey: 'idem-1' }),
    makeCallId({ user: USER, keyId: 'k', idempotencyKey: 'idem-1' }));
  assert.notEqual(makeCallId(), makeCallId());

  const { chain, calls } = mockChain();
  const out = await runMeteredCall(baseCall({ chain, prompt: secret }));
  assert.ok(!JSON.stringify(out).includes(secret));
  assert.ok(!JSON.stringify(calls).includes(secret));
  assert.equal(calls[0][1].callId, out.callId);
  assert.equal(out.promptHash, ph);
});

test('daily cap: 2 USDG per-USER default, boundary, tracker reserve/commit/release, UTC rollover', async () => {
  assert.equal(DEFAULT_DAILY_CAP_MICRO, 2_000_000);
  assert.equal(HOLD_EXPIRY_SECONDS, 3600);
  assert.equal(checkDailyCap({ spentMicro: 1_500_000, amountMicro: 500_000 }).allowed, true);
  assert.equal(checkDailyCap({ spentMicro: 1_500_001, amountMicro: 500_000 }).allowed, false);
  assert.equal(checkDailyCap({ spentMicro: 0, amountMicro: 1 }).scope, 'user');

  let now = Date.parse('2026-12-17T23:59:00Z');
  const tracker = createDailyCapTracker({ now: () => now });
  assert.equal(tracker.scope, 'user');
  const r1 = tracker.reserve(USER, 1_600_000);
  assert.throws(() => tracker.reserve(USER, 600_000),
    (e) => e.code === 'user_daily_cap_reached' && e.legacyCode === 'key_daily_cap_reached' && e.status === 402);
  // A different user has a fresh bucket; a keyId is NOT a bucket (fail closed).
  assert.equal(tracker.spentMicro(OTHER), 0);
  assert.throws(() => tracker.reserve('key-1', 1), (e) => e.code === 'invalid');
  assert.throws(() => tracker.spentMicro('key-1'), (e) => e.code === 'invalid');
  tracker.commit(r1, 1_200_000); // contract counts the full pre-charge; settle frees no cap space
  assert.equal(tracker.spentMicro(USER), 1_600_000);
  assert.equal(tracker.commit(r1, 1_200_000), false); // never double-adjust
  const r2 = tracker.reserve(USER, 400_000);
  tracker.release(r2); // release is only for a hold that never pre-charged
  assert.equal(tracker.spentMicro(USER), 1_600_000);
  now = Date.parse('2026-12-18T00:01:00Z'); // next UTC day
  assert.equal(tracker.spentMicro(USER), 0);

  // Over-cap call never reaches chain or execute — even under a fresh
  // keyId for the same user (v2: cap follows the user, not the key).
  const { chain, calls } = mockChain();
  const full = createDailyCapTracker();
  full.reserve(USER, 1_900_000);
  let executed = false;
  await assert.rejects(
    runMeteredCall(baseCall({ chain, keyId: 'brand-new-key', dailyCapTracker: full, execute: async () => { executed = true; } })),
    (e) => e.code === 'user_daily_cap_reached',
  );
  assert.equal(executed, false);
  assert.equal(calls.length, 0);
  // Same tracker, different user: not capped by USER's spend.
  const ok = mockChain();
  const out = await runMeteredCall(baseCall({ chain: ok.chain, user: OTHER, dailyCapTracker: full }));
  assert.equal(out.status, 'settled');
  assert.equal(out.dailyCapScope, 'user');
  assert.equal(out.holdExpirySeconds, 3600);
});

test('calldata descriptors: selectors, word layout, broadcast:false, no signer', async () => {
  // Selectors for the assumed ABI (keccak verified against transfer()).
  assert.deepEqual({ ...VAULT_SELECTORS_V1 }, {
    preCharge: '0xe5fa5213', settle: '0x4c11506b', refund: '0x7249fbb6',
  });
  assert.deepEqual({ ...VAULT_SELECTORS }, {
    ...VAULT_SELECTORS_V1,
    setOperatorAllowance: '0x436e3ef3', revokeOperatorAllowance: '0x66e96c6b',
    reclaimExpired: '0x7d2c2931', cancelWithdrawNonce: '0x904719d5',
    revokeOperator: '0xb674759c',
  });
  assert.equal(VAULT_ABI_SIGNATURES.setOperatorAllowance, 'setOperatorAllowance(uint256,uint256)');
  const callId = makeCallId({ user: USER, keyId: 'key-1', idempotencyKey: 'idem-abi' });
  const pre = encodePreChargeCalldata({ user: USER, keyId: 'key-1', amountMicro: 500_000, callId });
  assert.equal(pre.length, 2 + 8 + 64 * 4);
  assert.ok(pre.startsWith('0xe5fa5213'));
  assert.equal(pre.slice(10, 74), USER.slice(2).padStart(64, '0'));
  assert.equal(`0x${pre.slice(74, 138)}`, keyIdHash('key-1'));
  assert.equal(BigInt(`0x${pre.slice(138, 202)}`), 500_000n);
  assert.equal(`0x${pre.slice(202, 266)}`, callId);

  const settle = encodeSettleCalldata({ callId, actualCostMicro: 320_000, modelHash: modelHash('m'), promptHash: promptHash('p') });
  assert.ok(settle.startsWith('0x4c11506b'));
  assert.equal(settle.length, 2 + 8 + 64 * 4);
  assert.equal(BigInt(`0x${settle.slice(74, 138)}`), 320_000n);
  const refund = encodeRefundCalldata({ callId });
  assert.equal(refund, `0x7249fbb6${callId.slice(2)}`);

  const client = createVaultChainClient(enabledEnv);
  const d = client.preCharge({ user: USER, keyId: 'key-1', amountMicro: 500_000, callId });
  assert.deepEqual([d.to, d.data, d.broadcast, d.signingWired, d.chainId], [VAULT, pre, false, false, 4663]);
  assert.ok(!JSON.stringify(d).includes(OPERATOR_DUMMY));

  // Env complete but no injected signer: descriptor-only pre-charge must
  // abort before execute — an unpaid call never runs.
  let executed = false;
  await assert.rejects(
    runMeteredCall(baseCall({ execute: async () => { executed = true; } })),
    (e) => e.code === 'vault_signing_not_wired' && e.descriptor?.broadcast === false
      && e.vault.status === 'not_precharged',
  );
  assert.equal(executed, false);
});

test('metered flow: preCharge -> execute -> settle actual, fee 0, difference refunded by settle', async () => {
  const { chain, calls } = mockChain();
  const tracker = createDailyCapTracker();
  const out = await runMeteredCall(baseCall({ chain, dailyCapTracker: tracker }));
  assert.deepEqual(calls.map(([m]) => m), ['preCharge', 'settle']);
  assert.equal(calls[0][1].amountMicro, 500_000);
  assert.equal(calls[0][1].user, USER);
  assert.equal(calls[1][1].actualCostMicro, 320_000);
  assert.equal(calls[1][1].modelHash, modelHash('some/model'));
  assert.equal(out.status, 'settled');
  assert.equal(out.chargedMicro, 320_000);
  assert.equal(out.refundedMicro, 180_000);
  assert.equal(out.feeMicro, 0);
  assert.equal(out.fee, FEE);
  assert.equal(tracker.spentMicro(USER), 500_000); // cap counts the pre-charge, like the contract

  // Actual above the pre-charge is capped at the hold, never charged extra.
  const capped = mockChain();
  const out2 = await runMeteredCall(baseCall({
    chain: capped.chain, execute: async () => ({ actualMicro: 900_000 }),
  }));
  assert.equal(out2.chargedMicro, 500_000);
  assert.equal(out2.cappedAtPreCharge, true);
  assert.equal(capped.calls[1][1].actualCostMicro, 500_000);
});

test('execute failure refunds exactly once; refund failure surfaces reconciliation state', async () => {
  const { chain, calls } = mockChain();
  const tracker = createDailyCapTracker();
  const boom = new Error('upstream down'); boom.code = 'upstream_error'; boom.status = 502;
  await assert.rejects(
    runMeteredCall(baseCall({ chain, dailyCapTracker: tracker, execute: async () => { throw boom; } })),
    (e) => e === boom && e.vault.status === 'refunded' && e.vault.chargedMicro === 0,
  );
  assert.deepEqual(calls.map(([m]) => m), ['preCharge', 'refund']);
  assert.equal(tracker.spentMicro(USER), 500_000); // refunded hold still counted, like the contract

  const failing = mockChain({
    async refund(a) { this.calls?.push?.(['refund', a]); throw new Error('refund reverted'); },
  });
  await assert.rejects(
    runMeteredCall(baseCall({ chain: failing.chain, execute: async () => { throw boom; } })),
    (e) => e.code === 'vault_refund_failed' && e.vault.needsReconciliation === true
      && e.vault.status === 'refund_failed',
  );
  assert.deepEqual(failing.calls.map(([m]) => m), ['preCharge']); // settle never attempted
});

test('settle failure: one attempt, no retry, no refund, error state surfaces', async () => {
  let settleAttempts = 0;
  const { chain, calls } = mockChain({
    async settle(a) { settleAttempts++; calls.push(['settle', a]); throw new Error('settle reverted'); },
  });
  const tracker = createDailyCapTracker();
  await assert.rejects(
    runMeteredCall(baseCall({ chain, dailyCapTracker: tracker })),
    (e) => e.code === 'vault_settle_failed' && e.vault.status === 'settle_failed'
      && e.vault.needsReconciliation === true && e.result?.answer === 'hi'
      && e.vault.chargedMicro === 320_000,
  );
  assert.equal(settleAttempts, 1);
  assert.deepEqual(calls.map(([m]) => m), ['preCharge', 'settle']); // no refund: no double-charge path
  assert.equal(tracker.spentMicro(USER), 500_000); // estimate stays held until reconciled
});

test('preCharge failure: execute never runs, cap hold released', async () => {
  const { chain, calls } = mockChain({
    async preCharge(a) { calls.push(['preCharge', a]); throw new Error('insufficient vault balance'); },
  });
  const tracker = createDailyCapTracker();
  let executed = false;
  await assert.rejects(
    runMeteredCall(baseCall({ chain, dailyCapTracker: tracker, execute: async () => { executed = true; } })),
    (e) => e.code === 'vault_precharge_failed',
  );
  assert.equal(executed, false);
  assert.deepEqual(calls.map(([m]) => m), ['preCharge']);
  assert.equal(tracker.spentMicro(USER), 0);
});

test('rate limiter reuse: second call in window is refused before pre-charge', async () => {
  const { chain, calls } = mockChain();
  const limiter = createRateLimiter();
  const opts = baseCall({ chain, rateLimit: { limiter, limit: 1, windowMs: 60_000 } });
  await runMeteredCall(opts);
  await assert.rejects(runMeteredCall({ ...opts, dailyCapTracker: createDailyCapTracker() }),
    (e) => e.code === 'rate_limited' && e.status === 429);
  assert.deepEqual(calls.map(([m]) => m), ['preCharge', 'settle']);
});

test('x402 handler: disabled 403, missing domain extra 500, challenge shape when configured', async () => {
  const req = (url, init) => new Request(url, init);
  let r = await handleX402Request(req('https://example.com/api/v1/x402?amountMicro=10000'), {}, { rateLimitKey: 't1' });
  assert.deepEqual([r.status, r.body.error.code], [403, 'x402_disabled']);
  r = await handleX402Request(req('https://example.com/api/v1/x402?amountMicro=10000'),
    { VELTA_X402_ENABLED: '1', VELTA_X402_TEST_ENABLED: '1', VELTA_VAULT_ALLOWLIST: OPERATOR, VELTA_VAULT_ADDRESS: PINNED_VAULT }, { rateLimitKey: 't2' });
  assert.deepEqual([r.status, r.body.error.code], [500, 'not_configured']); // domain never guessed
  assert.equal(x402Config(x402Env).enabled, true);
  assert.equal(x402Config(x402Env).settleable, false);

  r = await handleX402Request(req('https://example.com/api/v1/x402?amountMicro=10000'), x402Env, { rateLimitKey: 't3' });
  assert.equal(r.status, 402);
  assert.equal(r.body.x402Version, 2);
  assert.deepEqual(JSON.parse(Buffer.from(r.headers['PAYMENT-REQUIRED'], 'base64').toString()), r.body);
  const [accepts] = r.body.accepts;
  assert.deepEqual(
    [accepts.scheme, accepts.network, accepts.amount, accepts.asset, accepts.payTo, accepts.extra],
    ['exact', 'eip155:4663', '10000', USDG.address, PINNED_VAULT.toLowerCase(), { name: 'Global Dollar', version: 'TEST-ONLY' }],
  );

  // Amount from POST body, exact decimal; invalid / missing / over-cap refused.
  r = await handleX402Request(req('https://example.com/api/v1/x402', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amountUsd: '0.01' }),
  }), x402Env, { rateLimitKey: 't4' });
  assert.equal(r.status, 402);
  assert.equal(r.body.accepts[0].amount, '10000');
  for (const [url, code] of [
    ['https://example.com/api/v1/x402', 'amount_required'],
    ['https://example.com/api/v1/x402?amountMicro=0', 'bad_amount'],
    ['https://example.com/api/v1/x402?amountMicro=10000001', 'limit_too_high'],
    ['https://example.com/api/v1/x402?amount=0.0000001', 'bad_amount'],
    ['https://example.com/api/v1/x402?amountMicro=100&amount=1', 'bad_amount'],
  ]) {
    const bad = await handleX402Request(req(url), x402Env, { rateLimitKey: `t-${code}-${url.length}` });
    assert.deepEqual([bad.status, bad.body.error.code], [400, code], url);
  }
});

test('x402 proof headers: structurally validated only, settleable:false, still 402, never settled', async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const challenge = await handleX402Request(
    new Request('https://example.com/api/v1/x402?amountMicro=10000'), x402Env, { rateLimitKey: 'p0' });
  const requirements = challenge.body.accepts[0];
  const payload = {
    x402Version: 2, accepted: { ...requirements },
    payload: {
      signature: `0x${'a'.repeat(130)}`,
      authorization: {
        from: USER, to: PINNED_VAULT, value: '10000',
        validAfter: String(nowSeconds - 10), validBefore: String(nowSeconds + 50),
        nonce: `0x${'9'.repeat(64)}`,
      },
    },
  };
  const header = Buffer.from(JSON.stringify(payload)).toString('base64');
  let r = await handleX402Request(new Request('https://example.com/api/v1/x402?amountMicro=10000', {
    headers: { 'payment-signature': header },
  }), x402Env, { rateLimitKey: 'p1' });
  assert.equal(r.status, 402);
  assert.equal(r.body.payment_validation.structurallyValid, true);
  assert.equal(r.body.payment_validation.signatureVerified, false);
  assert.equal(r.body.payment_validation.settleable, false);
  assert.equal(r.body.payment_validation.settled, false);

  payload.payload.authorization.value = '9999';
  r = await handleX402Request(new Request('https://example.com/api/v1/x402?amountMicro=10000', {
    headers: { 'payment-signature': Buffer.from(JSON.stringify(payload)).toString('base64') },
  }), x402Env, { rateLimitKey: 'p2' });
  assert.equal(r.status, 402);
  assert.equal(r.body.payment_validation.structurallyValid, false);
  assert.equal(r.body.payment_validation.reason, 'wrong_amount');
  assert.equal(r.body.payment_validation.settleable, false);

  // Vault ledger proof header: same honest treatment.
  const proof = Buffer.from(JSON.stringify({
    callId: makeCallId({ user: USER, keyId: 'key-1', idempotencyKey: 'proof-1' }),
    payer: USER, amountMicro: 10000, vault: PINNED_VAULT,
  })).toString('base64');
  r = await handleX402Request(new Request('https://example.com/api/v1/x402?amountMicro=10000', {
    headers: { 'x-velta-vault-proof': proof },
  }), x402Env, { rateLimitKey: 'p3' });
  assert.equal(r.status, 402);
  assert.equal(r.body.payment_validation.kind, 'vault_ledger_proof');
  assert.equal(r.body.payment_validation.structurallyValid, true);
  assert.equal(r.body.payment_validation.settleable, false);
  assert.equal(r.body.payment_validation.settled, false);
});

test('x402 route: GET/POST 403 x402_disabled by default, 402 + header when env configured', async () => {
  const keys = ['VELTA_X402_ENABLED', 'VELTA_X402_TEST_ENABLED', 'VELTA_VAULT_ALLOWLIST', 'VELTA_VAULT_ADDRESS', 'VELTA_X402_DOMAIN_NAME', 'VELTA_X402_DOMAIN_VERSION', 'APP_URL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    let res = await x402GET(new Request('https://example.com/api/v1/x402?amountMicro=10000'));
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, 'x402_disabled');
    res = await x402POST(new Request('https://example.com/api/v1/x402', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amountMicro: 10000 }),
    }));
    assert.equal(res.status, 403);

    Object.assign(process.env, x402Env);
    res = await x402GET(new Request('https://example.com/api/v1/x402?amountMicro=10000'));
    assert.equal(res.status, 402);
    const body = await res.json();
    assert.deepEqual(JSON.parse(Buffer.from(res.headers.get('payment-required'), 'base64').toString()), body);
    assert.equal(body.accepts[0].payTo, PINNED_VAULT.toLowerCase());
    res = await x402POST(new Request('https://example.com/api/v1/x402', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amountUsd: '0.02' }),
    }));
    assert.equal(res.status, 402);
    assert.equal((await res.json()).accepts[0].amount, '20000');
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
});

test('v2 descriptors: allowance/reclaim/cancel/revoke calldata, signer roles, broadcast:false', () => {
  const callId = makeCallId({ user: USER, keyId: 'key-1', idempotencyKey: 'idem-v2' });
  const expiry = Math.floor(Date.now() / 1000) + 7 * 86400;
  const allow = encodeSetOperatorAllowanceCalldata({ amountMicro: 2_000_000, expiry });
  assert.equal(allow, `0x436e3ef3${(2_000_000).toString(16).padStart(64, '0')}${expiry.toString(16).padStart(64, '0')}`);
  // Zero allowance is valid (off, expiry 0); positive + missing/past expiry fails closed.
  assert.ok(encodeSetOperatorAllowanceCalldata({ allowanceMicro: 0 }).endsWith('0'.repeat(128)));
  assert.throws(() => encodeSetOperatorAllowanceCalldata({ amountMicro: 5 }), (e) => e.code === 'bad_amount');
  assert.throws(() => encodeSetOperatorAllowanceCalldata({ amountMicro: 5, expiry: 1 }), (e) => e.code === 'invalid');
  assert.equal(encodeRevokeOperatorAllowanceCalldata(), '0x66e96c6b');
  assert.equal(encodeReclaimExpiredCalldata({ callId }), `0x7d2c2931${callId.slice(2)}`);
  assert.equal(encodeCancelWithdrawNonceCalldata(), '0x904719d5'); // no argument on-chain
  assert.equal(encodeRevokeOperatorCalldata(), '0xb674759c');
  for (const bad of [-1, 1.5, 'x', undefined]) {
    assert.throws(() => encodeSetOperatorAllowanceCalldata({ amountMicro: bad, expiry }), (e) => e.code === 'bad_amount');
  }

  const client = createVaultChainClient(enabledEnv);
  const dAllow = client.setOperatorAllowance({ amountMicro: 2_000_000, expiry });
  assert.deepEqual(
    [dAllow.method, dAllow.data, dAllow.signerRole, dAllow.callId, dAllow.broadcast, dAllow.signingWired],
    ['setOperatorAllowance', allow, 'user', null, false, false],
  );
  const dReclaim = client.describeReclaimExpired({ callId });
  assert.deepEqual([dReclaim.signerRole, dReclaim.callId, dReclaim.broadcast], ['any', callId, false]);
  assert.equal(client.cancelWithdrawNonce({}).signerRole, 'user');
  assert.equal(client.revokeOperatorAllowance({}).signerRole, 'user');
  assert.equal(client.revokeOperator({}).signerRole, 'owner'); // owner-only on-chain
  assert.equal(client.preCharge({ user: USER, keyId: 'k', amountMicro: 1, callId }).signerRole, 'operator');
});

test('v2 allowance gate: insufficient allowance blocks before cap/chain/execute; sufficient passes', async () => {
  const { chain, calls } = mockChain();
  const tracker = createDailyCapTracker();
  let executed = false;
  await assert.rejects(
    runMeteredCall(baseCall({
      chain, dailyCapTracker: tracker, operatorAllowanceMicro: 499_999,
      execute: async () => { executed = true; },
    })),
    (e) => e.code === 'operator_allowance_insufficient' && e.status === 403
      && e.vault.status === 'allowance_insufficient',
  );
  assert.equal(executed, false);
  assert.equal(calls.length, 0);
  assert.equal(tracker.spentMicro(USER), 0); // no cap space consumed

  const ok = mockChain();
  const out = await runMeteredCall(baseCall({
    chain: ok.chain, checkOperatorAllowance: async () => 500_000,
  }));
  assert.equal(out.status, 'settled');
  assert.equal(ok.calls[0][1].operatorAllowanceMicro, 500_000);
  assert.equal(ok.calls[0][1].holdExpirySeconds, 3600);

  // Expired allowance (even with amount left) blocks before execute.
  const expired = mockChain();
  await assert.rejects(
    runMeteredCall(baseCall({
      chain: expired.chain, operatorAllowanceMicro: 2_000_000,
      operatorAllowanceExpiry: Math.floor(Date.now() / 1000) - 1,
    })),
    (e) => e.code === 'operator_allowance_expired' && e.vault.status === 'allowance_expired',
  );
  assert.equal(expired.calls.length, 0);
});

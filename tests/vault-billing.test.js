// Gap 2/3/8: operator-test vault billing + x402 test mode.
// Mocked chain + staticCall simulation only; nothing broadcasts, no key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  billingTestConfig, x402TestConfig, assertAuthBinding, runVaultBillingTest,
  settleX402TestPayment, createMemoryJournal, createMemoryNonceStore,
  createDbJournal, createDbNonceStore, createSimulatedVaultChain,
  verifyVaultEventProof, verifyChainReceipt, OPERATOR_ADDRESS, VAULT_ADDRESS,
} from '../lib/vault-billing.js';
import { handleX402Request, checkTopUpAllowed } from '../lib/vault-ledger.js';
import { VAULT_TOPIC0 } from '../lib/vault-indexer.js';
import { configStatus } from '../lib/policy.js';
import { USDG } from '../lib/payments-deposits.js';

const OTHER = '0x3333333333333333333333333333333333333333';
const env = {
  VELTA_VAULT_ENABLED: '1',
  VELTA_VAULT_BILLING_TEST_ENABLED: '1',
  VELTA_VAULT_ADDRESS: '0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248',
  VELTA_VAULT_ALLOWLIST: '0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6',
  DATABASE_URL: 'postgres://present-only-never-echoed',
  VELTA_X402_ENABLED: '1',
  VELTA_X402_TEST_ENABLED: '1',
  VELTA_X402_DOMAIN_NAME: 'Global Dollar',
  VELTA_X402_DOMAIN_VERSION: 'TEST-ONLY',
  APP_URL: 'https://example.com',
};
const account = { id: 'u-op', email: 'op@example.com', wallet: OPERATOR_ADDRESS };
const apiKey = { id: 'k-op', user_id: 'u-op', status: 'active' };

function mockChain(state = {}) {
  const calls = [];
  const receipt = (method, a, amountMicro) => ({
    method, callId: a.callId, user: a.user || OPERATOR_ADDRESS, amountMicro,
    vault: VAULT_ADDRESS, chainId: 4663, simulated: true, broadcast: false,
  });
  return {
    calls,
    chain: {
      simulated: true, broadcasts: false,
      async readAccountState() {
        return {
          balanceMicro: 500_000, allowanceMicro: 50_000,
          allowanceExpiry: Math.floor(Date.now() / 1000) + 3600,
          spentTodayMicro: 0, dailyCapMicro: 2_000_000,
          killSwitch: false, operator: OPERATOR_ADDRESS, ...state,
        };
      },
      async preCharge(a) { calls.push(['preCharge', a]); return receipt('preCharge', a, a.amountMicro); },
      async settle(a) { calls.push(['settle', a]); return receipt('settle', a, a.actualCostMicro); },
      async refund(a) { calls.push(['refund', a]); return receipt('refund', a, a.amountMicro); },
    },
  };
}
const base = (over = {}) => ({
  account, apiKey, wallet: OPERATOR_ADDRESS, estimateMicro: 10_000,
  execute: async () => ({ actualMicro: 4_000 }),
  env, journal: createMemoryJournal(), rateLimit: false,
  idempotencyKey: 'test-call-1', ...over,
});

test('gates: default off, each missing flag blocks, operator key in env blocks, public stays closed', () => {
  assert.equal(billingTestConfig({}).enabled, false);
  assert.equal(billingTestConfig(env).enabled, true);
  for (const k of ['VELTA_VAULT_ENABLED', 'VELTA_VAULT_BILLING_TEST_ENABLED',
    'VELTA_VAULT_ADDRESS', 'VELTA_VAULT_ALLOWLIST', 'DATABASE_URL']) {
    const e = { ...env }; delete e[k];
    assert.equal(billingTestConfig(e).enabled, false, k);
  }
  assert.equal(billingTestConfig({ ...env, VELTA_VAULT_ADDRESS: OTHER }).enabled, false);
  assert.equal(billingTestConfig({ ...env, VELTA_VAULT_ALLOWLIST: OTHER }).enabled, false);
  assert.equal(billingTestConfig({ ...env, VELTA_VAULT_KILL_SWITCH: '1' }).enabled, false);
  assert.equal(billingTestConfig({ ...env, VELTA_KILL_SWITCH: '1' }).enabled, false);
  const withKey = billingTestConfig({ ...env, VELTA_OPERATOR_KEY: 'must-block' });
  assert.equal(withKey.enabled, false);
  assert.ok(withKey.reasons.includes('operator_key_must_not_be_in_web_env'));
  assert.ok(!JSON.stringify(billingTestConfig(env)).includes('present-only'));
  // Gap 8: allowlist alone never opens top-up; audit flag still required.
  assert.equal(checkTopUpAllowed(OPERATOR_ADDRESS, env).allowed, false);
  assert.ok(checkTopUpAllowed(OPERATOR_ADDRESS, env).reasons.includes('external_audit_not_passed'));
  const st = configStatus(env);
  assert.equal(st.billingTestMode, true);
  assert.equal(st.x402TestMode, true);
  assert.equal(st.billingEnabled, false);
  assert.equal(st.x402Enabled, false);
  assert.equal(st.topupsEnabled, false);
  assert.equal(x402TestConfig({ ...env, VELTA_X402_TEST_ENABLED: '0' }).enabled, false);
});

test('auth binding: wallet/key/account mismatch and non-operator wallet fail closed', async () => {
  assert.equal(assertAuthBinding({ account, apiKey, wallet: OPERATOR_ADDRESS, env }).wallet, OPERATOR_ADDRESS);
  for (const [args, code] of [
    [{ account: { ...account, wallet: null }, apiKey, wallet: OPERATOR_ADDRESS }, 'wallet_not_bound'],
    [{ account: { ...account, wallet: OTHER }, apiKey, wallet: OPERATOR_ADDRESS }, 'wallet_binding_mismatch'],
    [{ account, apiKey: { ...apiKey, user_id: 'someone-else' }, wallet: OPERATOR_ADDRESS }, 'key_binding_mismatch'],
    [{ account, apiKey: { ...apiKey, status: 'revoked' }, wallet: OPERATOR_ADDRESS }, 'key_not_active'],
    [{ account: { ...account, wallet: OTHER }, apiKey, wallet: OTHER }, 'operator_test_only'],
  ]) {
    assert.throws(() => assertAuthBinding({ ...args, env }), (e) => e.code === code, code);
  }
  let executed = false;
  await assert.rejects(
    runVaultBillingTest(base({ wallet: OTHER, execute: async () => { executed = true; } })),
    (e) => e.code === 'wallet_binding_mismatch',
  );
  assert.equal(executed, false);
});

test('billing flow: journal -> preCharge -> execute -> settle, replay idempotent, fee 0', async () => {
  const { chain, calls } = mockChain();
  const journal = createMemoryJournal();
  const out = await runVaultBillingTest(base({ chain, journal }));
  assert.equal(out.status, 'settled');
  assert.deepEqual([out.estimateMicro, out.chargedMicro, out.refundedMicro, out.feeMicro], [10_000, 4_000, 6_000, 0]);
  assert.deepEqual([out.simulated, out.broadcast], [true, false]);
  assert.deepEqual(calls.map(([m]) => m), ['preCharge', 'settle']);
  assert.equal((await journal.get(out.callId)).status, 'settled');
  const replay = await runVaultBillingTest(base({ chain, journal }));
  assert.equal(replay.replayed, true);
  assert.equal(replay.chargedMicro, 4_000);
  assert.equal(calls.length, 2, 'replay must not re-charge');
  await assert.rejects(
    runVaultBillingTest(base({ chain, journal, estimateMicro: 9_000 })),
    (e) => e.code === 'idempotency_conflict',
  );
});

test('billing flow: execute failure refunds; allowance/balance/cap/kill block before preCharge', async () => {
  const ok = mockChain();
  await assert.rejects(
    runVaultBillingTest(base({
      chain: ok.chain, idempotencyKey: 'test-refund-1',
      execute: async () => { throw new Error('upstream down'); },
    })),
    (e) => e.vault?.status === 'refunded' && e.vault.chargedMicro === 0,
  );
  assert.deepEqual(ok.calls.map(([m]) => m), ['preCharge', 'refund']);

  for (const [state, code] of [
    [{ allowanceMicro: 9_999 }, 'operator_allowance_insufficient'],
    [{ allowanceExpiry: 1 }, 'operator_allowance_expired'],
    [{ balanceMicro: 1 }, 'insufficient_vault_balance'],
    [{ spentTodayMicro: 1_995_000 }, 'user_daily_cap_reached'],
    [{ killSwitch: true }, 'vault_killed'],
    [{ operator: OTHER }, 'operator_mismatch'],
  ]) {
    const m = mockChain(state);
    await assert.rejects(
      runVaultBillingTest(base({ chain: m.chain, idempotencyKey: `gate-${code}` })),
      (e) => e.code === code, code,
    );
    assert.equal(m.calls.length, 0, code);
  }
});

test('broadcast chain refused; rate limit enforced', async () => {
  const { chain } = mockChain();
  await assert.rejects(
    runVaultBillingTest(base({ chain: { ...chain, simulated: false, broadcasts: true } })),
    (e) => e.code === 'vault_broadcast_not_enabled',
  );
  const m = mockChain();
  const opts = base({ chain: m.chain, rateLimit: { limit: 1, windowMs: 60_000 } });
  await runVaultBillingTest({ ...opts, idempotencyKey: 'rl-1' });
  await assert.rejects(
    runVaultBillingTest({ ...opts, journal: createMemoryJournal(), idempotencyKey: 'rl-2' }),
    (e) => e.code === 'rate_limited' && e.status === 429,
  );
});

test('staticCall simulator: preCharge eth_call from operator, settle/refund shadow, revert fails closed', async () => {
  const seen = [];
  const word = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    const data = body.params[0].data;
    // operator() returns the operator address word; allowance 2 words.
    const result = data.length === 10 && body.params[0].from === undefined && seen.length > 5
      ? word(0) : word(0);
    return { text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) };
  };
  const chain = createSimulatedVaultChain({ env, fetchImpl });
  const callId = `0x${'ab'.repeat(32)}`;
  const pre = await chain.preCharge({ user: OPERATOR_ADDRESS, keyId: 'k-op', amountMicro: 1000, callId });
  assert.deepEqual([pre.simulated, pre.broadcast, pre.simulation], [true, false, 'eth_call_staticcall']);
  assert.equal(seen[0].method, 'eth_call');
  assert.equal(seen[0].params[0].from, OPERATOR_ADDRESS);
  assert.equal(seen[0].params[0].to, VAULT_ADDRESS);
  const settle = await chain.settle({ callId, actualCostMicro: 400, heldMicro: 1000, user: OPERATOR_ADDRESS });
  assert.equal(settle.simulation, 'shadow_journal_hold');
  await assert.rejects(chain.settle({ callId, actualCostMicro: 1001, heldMicro: 1000 }),
    (e) => e.code === 'bad_amount');

  const reverting = createSimulatedVaultChain({
    env,
    fetchImpl: async () => ({
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted: secret provider text' } }),
    }),
  });
  await assert.rejects(
    reverting.preCharge({ user: OPERATOR_ADDRESS, keyId: 'k', amountMicro: 1, callId }),
    (e) => e.code === 'vault_simulation_reverted' && !e.message.includes('secret'),
  );
});

test('receipt proof: pinned-vault event log verification, wrong vault/amount rejected', () => {
  const callId = `0x${'cd'.repeat(32)}`;
  const topicAddr = (a) => `0x${'0'.repeat(24)}${a.slice(2)}`;
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  const settledLog = {
    address: VAULT_ADDRESS,
    topics: [VAULT_TOPIC0.Settled, callId, topicAddr(OPERATOR_ADDRESS)],
    data: `0x${word(10_000)}${word(4_000)}${word(6_000)}`,
    blockNumber: '0x10', logIndex: '0x0', txHash: `0x${'ef'.repeat(32)}`,
  };
  assert.equal(verifyVaultEventProof(settledLog, {
    event: 'Settled', callId, user: OPERATOR_ADDRESS, amountMicro: 10_000, chargedMicro: 4_000,
  }).verified, true);
  assert.equal(verifyVaultEventProof({ ...settledLog, address: OTHER }, {
    event: 'Settled', callId, user: OPERATOR_ADDRESS,
  }).verified, false);
  assert.equal(verifyVaultEventProof(settledLog, {
    event: 'Settled', callId, user: OPERATOR_ADDRESS, chargedMicro: 5_000,
  }).reason, 'wrong_charged_amount');
  assert.equal(verifyChainReceipt(
    { method: 'settle', callId, simulated: true, broadcast: false, txHash: `0x${'ef'.repeat(32)}` },
    { method: 'settle', callId, user: OPERATOR_ADDRESS, amountMicro: 4_000, simulated: true },
  ).reason, 'simulated_receipt_claims_tx');
});

test('db journal/nonce SQL shape: insert-on-conflict, guarded transition, atomic nonce consume', async () => {
  const queries = [];
  const query = async (text, params) => {
    queries.push([text.replace(/\s+/g, ' '), params]);
    if (text.includes('INSERT INTO vault_billing_journal')) {
      return [{ call_id: params[0], account_id: params[1], wallet: params[2], key_id: params[3],
        estimate_micro: params[4], status: 'begun', simulated: true }];
    }
    if (text.includes('UPDATE vault_billing_journal')) {
      return [{ call_id: params[0], account_id: 'u-op', wallet: OPERATOR_ADDRESS, key_id: 'k-op',
        estimate_micro: 10_000, status: params[2], simulated: true }];
    }
    if (text.includes('INSERT INTO x402_nonces')) return [{ payer: params[0] }];
    return [];
  };
  const journal = createDbJournal(query);
  assert.equal(journal.durable, true);
  const begun = await journal.begin({
    callId: `0x${'ab'.repeat(32)}`, accountId: 'u-op', wallet: OPERATOR_ADDRESS,
    keyId: 'k-op', estimateMicro: 10_000, simulated: true,
  });
  assert.equal(begun.created, true);
  assert.match(queries[0][0], /ON CONFLICT \(call_id\) DO NOTHING/);
  const moved = await journal.transition(begun.entry.callId, ['begun'], 'precharged', {});
  assert.equal(moved.status, 'precharged');
  assert.match(queries[1][0], /status = ANY/);
  const nonces = createDbNonceStore(query);
  assert.equal(await nonces.consume({
    payer: OPERATOR_ADDRESS, nonce: `0x${'12'.repeat(32)}`, amountMicro: 1000, expiresAt: 1,
  }), true);
  assert.match(queries[2][0], /ON CONFLICT \(payer, nonce\) DO NOTHING/);
});

function x402Proof({ payer = OPERATOR_ADDRESS, nonce = `0x${'9'.repeat(64)}`, amount = '10000' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return Buffer.from(JSON.stringify({
    x402Version: 2,
    accepted: {
      scheme: 'exact', network: 'eip155:4663', amount, asset: USDG.address,
      payTo: VAULT_ADDRESS, maxTimeoutSeconds: 60,
      extra: { name: 'Global Dollar', version: 'TEST-ONLY' },
    },
    payload: {
      signature: `0x${'a'.repeat(130)}`,
      authorization: {
        from: payer, to: VAULT_ADDRESS, value: amount,
        validAfter: String(now - 10), validBefore: String(now + 50), nonce,
      },
    },
  })).toString('base64');
}

test('x402: challenge 402 + PAYMENT-REQUIRED in test mode, public off without test flag/allowlist', async () => {
  const req = (headers = {}) => new Request('https://example.com/api/v1/x402?amountMicro=10000', { headers });
  let r = await handleX402Request(req(), { ...env, VELTA_X402_TEST_ENABLED: '0' }, { rateLimitKey: 'x1' });
  assert.deepEqual([r.status, r.body.error.code], [403, 'x402_disabled']);
  r = await handleX402Request(req(), { ...env, VELTA_VAULT_ALLOWLIST: OTHER }, { rateLimitKey: 'x2' });
  assert.equal(r.status, 403);
  r = await handleX402Request(req(), env, { rateLimitKey: 'x3' });
  assert.equal(r.status, 402);
  const required = JSON.parse(Buffer.from(r.headers['PAYMENT-REQUIRED'], 'base64').toString());
  assert.deepEqual(required, r.body);
  const [a] = r.body.accepts;
  assert.deepEqual([a.network, a.amount, a.asset, a.payTo],
    ['eip155:4663', '10000', USDG.address, VAULT_ADDRESS]);
});

test('x402 test settle: operator proof settles via ledger test path, replay 409, non-operator 402', async () => {
  const { chain, calls } = mockChain();
  const journal = createMemoryJournal();
  const nonceStore = createMemoryNonceStore();
  const settleTestPayment = (args) => settleX402TestPayment({
    account, apiKey, env, chain, journal, nonceStore, ...args,
  });
  const req = (header) => new Request('https://example.com/api/v1/x402?amountMicro=10000',
    { headers: { 'payment-signature': header } });
  const opts = { nonceStore, settleTestPayment };

  let r = await handleX402Request(req(x402Proof()), env, { rateLimitKey: 's1', ...opts });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.paid, r.body.testMode, r.body.broadcast, r.body.signatureVerified],
    [true, true, false, false]);
  assert.equal(r.body.settlement.chargedMicro, 10_000);
  assert.deepEqual(calls.map(([m]) => m), ['preCharge', 'settle']);

  r = await handleX402Request(req(x402Proof()), env, { rateLimitKey: 's2', ...opts });
  assert.deepEqual([r.status, r.body.error.code], [409, 'nonce_replay']);
  assert.equal(calls.length, 2, 'replay must not settle again');

  r = await handleX402Request(
    req(x402Proof({ payer: OTHER, nonce: `0x${'8'.repeat(64)}` })), env,
    { rateLimitKey: 's3', ...opts },
  );
  assert.equal(r.status, 402);
  assert.equal(r.body.payment_validation.reason, 'operator_test_only');
  assert.equal(r.body.payment_validation.settled, false);

  // Without injected settler/nonce store: plain 402, never settled.
  r = await handleX402Request(
    req(x402Proof({ nonce: `0x${'7'.repeat(64)}` })), env, { rateLimitKey: 's4' },
  );
  assert.equal(r.status, 402);
  assert.equal(r.body.payment_validation.settled, false);
});

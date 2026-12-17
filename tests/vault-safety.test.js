import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  vaultConfig, vaultAllowlist, isAllowlisted, checkTopUpAllowed, assertTopUpAllowed,
  vaultKillSwitchOn, runMeteredCall, createDailyCapTracker, createRateLimiter,
  vaultRateLimit, handleX402Request, DEFAULT_DAILY_CAP_MICRO, createVaultChainClient,
} from '../lib/vault-ledger.js';
import { evaluateReserves } from '../lib/vault-monitor.js';

const VAULT = '0x1111111111111111111111111111111111111111';
const USER = '0x2222222222222222222222222222222222222222';
const OTHER = '0x3333333333333333333333333333333333333333';
const enabledEnv = {
  VELTA_VAULT_ENABLED: '1', VELTA_VAULT_ADDRESS: VAULT,
  VELTA_OPERATOR_KEY: 'present-by-name-only-test-fixture',
};
const mockChain = () => {
  const calls = [];
  return { calls, chain: {
    broadcasts: true,
    async preCharge(a) { calls.push(['preCharge', a]); return { txHash: '0xpre' }; },
    async settle(a) { calls.push(['settle', a]); return { txHash: '0xsettle' }; },
    async refund(a) { calls.push(['refund', a]); return { txHash: '0xrefund' }; },
  } };
};
const baseCall = (over = {}) => ({
  user: USER, keyId: 'key-1', estimateMicro: 100_000,
  env: enabledEnv, dailyCapTracker: createDailyCapTracker(), rateLimit: false,
  model: 'some/model', prompt: 'hi',
  execute: async () => ({ answer: 'hi', actualMicro: 50_000 }),
  ...over,
});

test('early-phase cap: server default and env clamp at 2 USDG/day per user', () => {
  assert.equal(DEFAULT_DAILY_CAP_MICRO, 2_000_000);
  assert.equal(vaultConfig(enabledEnv).dailyCapMicro, 2_000_000);
  assert.equal(vaultConfig(enabledEnv).dailyCapPerUserMicro, 2_000_000);
  assert.equal(vaultConfig(enabledEnv).dailyCapScope, 'user');
  assert.equal(vaultConfig(enabledEnv).topupsEnabled, false); // v2 compat opens nothing
  assert.equal(vaultConfig({ ...enabledEnv, VELTA_VAULT_DAILY_CAP_USDG: '10' }).dailyCapMicro, 2_000_000);
  assert.equal(vaultConfig({ ...enabledEnv, VELTA_VAULT_DAILY_CAP_USDG: '1' }).dailyCapMicro, 1_000_000);
  assert.equal(vaultConfig({ ...enabledEnv, VELTA_VAULT_DAILY_CAP_USDG: 'garbage' }).dailyCapMicro, 2_000_000);
});

test('allowlist: fail-closed parsing, top-up needs audit + enable + listed + no kill', () => {
  assert.equal(vaultAllowlist({}).size, 0);
  assert.equal(isAllowlisted(USER, {}), false);
  const env = { VELTA_VAULT_ALLOWLIST: `${USER}, not-an-address 0x0000000000000000000000000000000000000000` };
  assert.equal(vaultAllowlist(env).size, 1);
  assert.equal(isAllowlisted(USER.toUpperCase().replace('0X', '0x'), env), true);
  assert.equal(isAllowlisted(OTHER, env), false);

  // Allowlisted but no external audit yet: still closed.
  let check = checkTopUpAllowed(USER, { ...env, VELTA_VAULT_TOPUP_ENABLED: '1' });
  assert.equal(check.allowed, false);
  assert.ok(check.reasons.includes('external_audit_not_passed'));
  // Audit passed but not enabled / not listed / kill on: closed.
  check = checkTopUpAllowed(OTHER, { ...env, VELTA_VAULT_AUDIT_PASSED: '1', VELTA_VAULT_TOPUP_ENABLED: '1' });
  assert.deepEqual(check.reasons, ['not_allowlisted']);
  check = checkTopUpAllowed(USER, { ...env, VELTA_VAULT_AUDIT_PASSED: '1', VELTA_VAULT_TOPUP_ENABLED: '1', VELTA_VAULT_KILL_SWITCH: '1' });
  assert.deepEqual(check.reasons, ['kill_switch_on']);
  // All conditions: allowed, fee 0.
  const open = { ...env, VELTA_VAULT_AUDIT_PASSED: '1', VELTA_VAULT_TOPUP_ENABLED: '1' };
  assert.equal(checkTopUpAllowed(USER, open).allowed, true);
  assert.equal(assertTopUpAllowed(USER, open).fee, 0);
  assert.throws(() => assertTopUpAllowed(USER, env), (e) => e.code === 'topup_closed' && e.status === 403);
  assert.equal(vaultConfig(enabledEnv).topupsEnabled, false);
});

test('allowlist configured: unlisted user cannot spend, listed can', async () => {
  const env = { ...enabledEnv, VELTA_VAULT_ALLOWLIST: OTHER };
  const { chain, calls } = mockChain();
  let executed = false;
  await assert.rejects(
    runMeteredCall(baseCall({ env, chain, execute: async () => { executed = true; } })),
    (e) => e.code === 'not_allowlisted' && e.status === 403,
  );
  assert.equal(executed, false);
  assert.equal(calls.length, 0);
  const ok = mockChain();
  const out = await runMeteredCall(baseCall({
    env: { ...enabledEnv, VELTA_VAULT_ALLOWLIST: USER }, chain: ok.chain,
  }));
  assert.equal(out.status, 'settled');
});

test('server kill switch blocks new calls before execute; refund path unaffected in contract tests', async () => {
  assert.equal(vaultKillSwitchOn({ VELTA_VAULT_KILL_SWITCH: '1' }), true);
  assert.equal(vaultKillSwitchOn({ VELTA_VAULT_KILL_SWITCH: 'true' }), false); // exactly "1"
  const { chain, calls } = mockChain();
  let executed = false;
  await assert.rejects(
    runMeteredCall(baseCall({
      env: { ...enabledEnv, VELTA_VAULT_KILL_SWITCH: '1' }, chain,
      execute: async () => { executed = true; },
    })),
    (e) => e.code === 'vault_killed' && e.status === 503,
  );
  assert.equal(executed, false);
  assert.equal(calls.length, 0);
});

test('rate limit: per-key limiter trips, x402 limiter returns 429', async () => {
  const limiter = createRateLimiter();
  limiter('k', { limit: 2, windowMs: 60_000 });
  limiter('k', { limit: 2, windowMs: 60_000 });
  assert.throws(() => limiter('k', { limit: 2, windowMs: 60_000 }),
    (e) => e.code === 'rate_limited' && e.status === 429 && e.retryAfter >= 1);
  limiter('other-key', { limit: 2, windowMs: 60_000 }); // separate bucket

  // runMeteredCall honours an injected limiter: second call same bucket trips.
  const shared = createRateLimiter();
  const first = mockChain();
  await runMeteredCall(baseCall({ chain: first.chain, rateLimit: { limit: 1, windowMs: 60_000, limiter: shared } }));
  const second = mockChain();
  await assert.rejects(
    runMeteredCall(baseCall({ chain: second.chain, rateLimit: { limit: 1, windowMs: 60_000, limiter: shared } })),
    (e) => e.code === 'rate_limited' && e.status === 429,
  );
  assert.equal(second.calls.length, 0);

  // vaultRateLimit shared helper trips at its limit for a fresh key.
  const key = `test-${Date.now()}`;
  vaultRateLimit(key, { limit: 1 });
  assert.throws(() => vaultRateLimit(key, { limit: 1 }), (e) => e.code === 'rate_limited');

  // x402: disabled by default (403), never settles.
  const req = new Request('https://example.com/api/v1/x402?amountMicro=1000');
  const res = await handleX402Request(req, {}, { rateLimitKey: `t-${Date.now()}` });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'x402_disabled');
});

test('reserves monitor: exact/surplus ok, 1-unit shortfall critical, no auto-freeze claim', () => {
  const exact = evaluateReserves({ reserves: '4000', totalBalances: '0', totalHeld: '0', operatorBalance: '4000', killSwitch: false, dailyCapPerKey: '10000000' });
  assert.equal(exact.dailyCapPerUser, 10000000n); // fallback from v1 field
  assert.equal(exact.dailyCapScope, 'key');
  const v2 = evaluateReserves({ reserves: '4000', totalBalances: '0', totalHeld: '0', operatorBalance: '4000', dailyCapPerUser: '2000000', dailyCapScope: 'user' });
  assert.equal(v2.dailyCapPerUser, 2000000n);
  assert.equal(v2.dailyCapPerKey, 2000000n);
  assert.equal(v2.dailyCapScope, 'user');
  assert.equal(exact.ok, true);
  assert.equal(exact.severity, 'exact');
  assert.equal(exact.autoFreezePossible, false);
  const surplus = evaluateReserves({ reserves: 5000n, totalBalances: 1000n, totalHeld: 0n, operatorBalance: 4000n });
  assert.equal(surplus.ok, true);
  assert.equal(surplus.surplus, 0n + 0n); // 5000 - 5000
  const surplus2 = evaluateReserves({ reserves: 6000n, totalBalances: 1000n, totalHeld: 0n, operatorBalance: 4000n });
  assert.equal(surplus2.severity, 'surplus');
  assert.equal(surplus2.surplus, 1000n);
  const short = evaluateReserves({ reserves: 3999n, totalBalances: 0n, totalHeld: 0n, operatorBalance: 4000n });
  assert.equal(short.ok, false);
  assert.equal(short.severity, 'critical');
  assert.equal(short.shortfall, 1n);
  assert.match(short.freezeAction, /Safe.*setKillSwitch/);
  assert.equal(short.autoFreezePossible, false);
});

test('v2 fail-closed: user-signed descriptors never broadcast; kill blocks new calls only', async () => {
  // Even fully env-configured, every v2 descriptor is broadcast:false /
  // signingWired:false, and user actions are labelled signerRole user.
  const client = createVaultChainClient(enabledEnv);
  for (const d of [
    client.setOperatorAllowance({ amountMicro: 2_000_000, expiry: Math.floor(Date.now() / 1000) + 86400 }),
    client.revokeOperator({}),
    client.cancelWithdrawNonce({}),
    client.reclaimExpired({ callId: `0x${'ab'.repeat(32)}` }),
  ]) {
    assert.equal(d.broadcast, false);
    assert.equal(d.signingWired, false);
    assert.equal(d.descriptor, true);
  }
  assert.equal(client.setOperatorAllowance({ amountMicro: 1, expiry: Math.floor(Date.now() / 1000) + 86400 }).signerRole, 'user');
  assert.equal(client.revokeOperator({}).signerRole, 'owner');
  // Disabled env: v2 descriptors throw vault_disabled like v1 ops.
  const off = createVaultChainClient({});
  assert.throws(() => off.setOperatorAllowance({ amountMicro: 1, expiry: 9999999999 }), (e) => e.code === 'vault_disabled');
  assert.throws(() => off.reclaimExpired({ callId: `0x${'ab'.repeat(32)}` }), (e) => e.code === 'vault_disabled');
  // Top-up stays closed in v2 compat: no audit flag, no opening.
  assert.equal(checkTopUpAllowed(USER, { VELTA_VAULT_ALLOWLIST: USER, VELTA_VAULT_TOPUP_ENABLED: '1' }).allowed, false);

  // Kill switch on: new metered call blocked, but settle/refund/reclaim
  // descriptors still build (v2 settle-during-kill; funds never stranded
  // by the server gate).
  const killedEnv = { ...enabledEnv, VELTA_VAULT_KILL_SWITCH: '1' };
  const { chain, calls } = mockChain();
  await assert.rejects(runMeteredCall(baseCall({ env: killedEnv, chain })),
    (e) => e.code === 'vault_killed');
  assert.equal(calls.length, 0);
  const killedClient = createVaultChainClient(killedEnv);
  const callId = `0x${'cd'.repeat(32)}`;
  assert.equal(killedClient.settle({ callId, actualCostMicro: 1, modelHash: 'm', promptHash: 'p' }).method, 'settle');
  assert.equal(killedClient.refund({ callId }).method, 'refund');
  assert.equal(killedClient.reclaimExpired({ callId }).method, 'reclaimExpired');
});

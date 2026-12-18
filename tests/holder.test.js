import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  applyReading, evaluateHolder, holderConfig, holderDailyLimit, linkMessage, needsRecheck,
  personalDigest, readHolderBalance, recoverPersonalSigner, VELTA_TOKEN,
} from '../lib/holder.js';
import { addressOf, privateKeyFrom, signDigest } from '../lib/evm-signer.js';
import { FREE_LIMITS, configStatus } from '../lib/policy.js';
import { ACCOUNTS_SCHEMA } from '../lib/accounts-schema.js';

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');
const ON = { VELTA_HOLDER_TIER: '1', VELTA_HOLDER_MIN: '1000' };
const H = 3600_000;

// Hardhat's well-known test key #0. Never used for anything real.
const KEY = privateKeyFrom('ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const ADDR = addressOf(KEY);
const sign = (message, d = KEY) => {
  const { r, s, yParity } = signDigest(d, personalDigest(message));
  return '0x' + r.toString(16).padStart(64, '0') + s.toString(16).padStart(64, '0') + (27 + yParity).toString(16);
};

test('holder: off by default and needs both the flag and a minimum', () => {
  assert.equal(holderConfig({}).enabled, false);
  assert.equal(holderConfig({ VELTA_HOLDER_TIER: '1' }).enabled, false);
  assert.equal(holderConfig({ VELTA_HOLDER_MIN: '1000' }).enabled, false);
  assert.equal(holderConfig({ VELTA_HOLDER_TIER: '1', VELTA_HOLDER_MIN: '0' }).enabled, false);
  assert.equal(holderConfig({ VELTA_HOLDER_TIER: '1', VELTA_HOLDER_MIN: '-5' }).enabled, false);
  const c = holderConfig(ON);
  assert.equal(c.enabled, true);
  assert.equal(c.min, 1000n);
  assert.equal(c.baseDaily, FREE_LIMITS.perAccountPerDay);
  assert.equal(configStatus({}).holderTierEnabled, false);
  assert.equal(configStatus(ON).holderTierEnabled, true);
});

test('holder: daily limit is clamped above the free limit and within the shared pool', () => {
  assert.equal(holderConfig({ ...ON, VELTA_HOLDER_DAILY: '5000' }).daily, 30); // out of range -> default
  assert.equal(holderConfig({ ...ON, VELTA_HOLDER_DAILY: '5' }).daily, 30);
  assert.equal(holderConfig({ ...ON, VELTA_HOLDER_DAILY: String(FREE_LIMITS.perDay) }).daily, FREE_LIMITS.perDay);
  assert.ok(holderConfig(ON).daily <= FREE_LIMITS.perDay);
});

test('holder: personal_sign digest matches the standard vector', () => {
  // ethers.hashMessage("hello world")
  assert.equal(personalDigest('hello world').toString('hex'), 'd9eba16ed0ecae432b71fe008c98cc872bb4cc214d3220a36f365326cf807d68');
});

test('holder: signature recovers the signer, and tampering is refused', () => {
  assert.equal(ADDR, '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
  const msg = linkMessage({ address: ADDR, userId: 'u_1', nonce: 'a'.repeat(32), issuedAt: '2026-12-19T00:00:00.000Z' });
  assert.match(msg, /no transaction, costs no gas and moves no funds/);
  assert.match(msg, /Chain ID: 4663/);
  const sig = sign(msg);
  assert.equal(recoverPersonalSigner(msg, sig), ADDR);
  assert.notEqual(recoverPersonalSigner(msg.replace('u_1', 'u_2'), sig), ADDR);
  const other = privateKeyFrom('59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
  assert.notEqual(recoverPersonalSigner(msg, sign(msg, other)), ADDR);
  // High-s (malleable) and malformed signatures are refused.
  const r = sig.slice(2, 66), s = BigInt('0x' + sig.slice(66, 130));
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const highS = '0x' + r + (N - s).toString(16).padStart(64, '0') + '1c';
  assert.throws(() => recoverPersonalSigner(msg, highS), { code: 'invalid_signature' });
  assert.throws(() => recoverPersonalSigner(msg, '0x1234'), { code: 'invalid_signature' });
  assert.throws(() => recoverPersonalSigner(msg, sig.slice(0, -2) + '05'), { code: 'invalid_signature' });
});

test('holder: tier applies only after the holding period, and a drop resets it', () => {
  const cfg = holderConfig(ON);
  const t0 = Date.UTC(2026, 11, 19);
  let row = applyReading({ address: ADDR }, 1500n, t0, cfg);
  assert.equal(row.ok, true);
  assert.equal(evaluateHolder(row, t0 + 23 * H, cfg).active, false);
  assert.equal(evaluateHolder(row, t0 + 23 * H, cfg).reason, 'holding_period');
  assert.equal(evaluateHolder(row, t0 + 24 * H, cfg).active, true);
  assert.equal(evaluateHolder(row, t0 + 24 * H, cfg).limit, cfg.daily);
  // Still holding at a re-read: the clock keeps running.
  row = applyReading(row, 2000n, t0 + 6 * H, cfg);
  assert.equal(row.ok_since, t0);
  // Dropped below the minimum: tier off and the clock resets.
  row = applyReading(row, 999n, t0 + 30 * H, cfg);
  assert.equal(evaluateHolder(row, t0 + 31 * H, cfg).active, false);
  row = applyReading(row, 1000n, t0 + 32 * H, cfg);
  assert.equal(row.ok_since, t0 + 32 * H);
  assert.equal(evaluateHolder(row, t0 + 40 * H, cfg).active, false);
  assert.equal(evaluateHolder(null, t0, cfg).reason, 'no_wallet');
  assert.equal(evaluateHolder(row, t0, holderConfig({})).limit, FREE_LIMITS.perAccountPerDay);
  assert.equal(needsRecheck({ checked_at: t0 }, t0 + 5 * H, cfg), false);
  assert.equal(needsRecheck({ checked_at: t0 }, t0 + 6 * H, cfg), true);
});

test('holder: daily limit fails closed and re-reads the balance on schedule', async () => {
  const t0 = Date.UTC(2026, 11, 19);
  const saved = [];
  const store = (row) => ({ getHolder: async () => row, saveHolder: async (_u, r) => saved.push(r) });
  const held = { address: ADDR, ok: true, ok_since: t0 - 48 * H, checked_at: t0 - 1 * H, balance: '5000' };
  // Off: base limit, store never touched.
  assert.equal(await holderDailyLimit('u', { env: {}, store: { getHolder: () => { throw new Error('touched'); } } }), FREE_LIMITS.perAccountPerDay);
  // On, fresh reading, held long enough: holder limit.
  assert.equal(await holderDailyLimit('u', { env: ON, store: store(held), now: t0 }), 30);
  // Stale reading + RPC down: base limit, nothing saved.
  const stale = { ...held, checked_at: t0 - 7 * H };
  assert.equal(await holderDailyLimit('u', { env: ON, store: store(stale), now: t0, readBalance: async () => { throw new Error('rpc'); } }), FREE_LIMITS.perAccountPerDay);
  assert.equal(saved.length, 0);
  // Stale reading, balance dropped: base limit and the reset is saved.
  assert.equal(await holderDailyLimit('u', { env: ON, store: store(stale), now: t0, readBalance: async () => 10n }), FREE_LIMITS.perAccountPerDay);
  assert.equal(saved.at(-1).ok, false);
  // Store error: base limit.
  assert.equal(await holderDailyLimit('u', { env: ON, store: { getHolder: async () => { throw new Error('db'); } }, now: t0 }), FREE_LIMITS.perAccountPerDay);
  // No wallet linked: base limit.
  assert.equal(await holderDailyLimit('u', { env: ON, store: store(null), now: t0 }), FREE_LIMITS.perAccountPerDay);
});

test('holder: balance is read with balanceOf and decimals from the official contract only', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const data = body.params[0].data;
    const result = data.startsWith('0x313ce567') ? '0x12' : '0x' + (1234n * 10n ** 18n + 5n).toString(16);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  assert.equal(await readHolderBalance(ADDR, { fetchFn }), 1234n);
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.url, 'https://rpc.mainnet.chain.robinhood.com');
    assert.equal(c.body.method, 'eth_call');
    assert.equal(c.body.params[0].to, VELTA_TOKEN);
  }
  assert.ok(calls.some((c) => c.body.params[0].data === '0x70a08231' + ADDR.slice(2).padStart(64, '0')));
  await assert.rejects(readHolderBalance('not-an-address', { fetchFn }), { code: 'invalid_address' });
  await assert.rejects(readHolderBalance(ADDR, { fetchFn: async () => ({ ok: true, json: async () => ({ error: { message: 'x' } }) }) }));
});

test('holder: official contract, schema and routes are wired and fail closed', async () => {
  assert.equal(VELTA_TOKEN, '0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504'.toLowerCase());
  const schema = ACCOUNTS_SCHEMA.join('\n');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS holder_wallets\(\s*user_id TEXT PRIMARY KEY, address TEXT UNIQUE NOT NULL/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS holder_nonces/);
  const core = await read('lib/core.js');
  assert.match(core, /limit: accountDailyLimit, seconds: 86400/);
  assert.match(core, /DELETE FROM holder_nonces WHERE nonce=\$\{nonce\} AND user_id=\$\{userId\} AND expires_at > now\(\)\s+RETURNING/);
  for (const p of ['app/api/holder/nonce/route.js', 'app/api/holder/link/route.js']) {
    const src = await read(p);
    assert.match(src, /holder_tier_disabled/, p);
    assert.match(src, /requireUser/, p);
    assert.doesNotMatch(src, /sendTransaction|eth_sendRawTransaction|transfer\(|approve\(/, p);
  }
  const link = await read('app/api/holder/link/route.js');
  assert.match(link, /signer !== pending\.address/);
  assert.match(link, /wallet_in_use/);
  // The old payment wallet routes stay hard-disabled.
  for (const p of ['app/api/wallet/nonce/route.js', 'app/api/wallet/link/route.js']) {
    assert.match(await read(p), /paymentsDisabled/, p);
  }
});

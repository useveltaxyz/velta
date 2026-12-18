// $VELTA holder tier: holding $VELTA raises an account's daily free-request
// limit. Off unless the operator sets VELTA_HOLDER_TIER=1 and VELTA_HOLDER_MIN.
//
// Rules, all enforced here:
// - Read-only. A wallet is linked by signing a plain-text message (EIP-191
//   personal_sign): no transaction, no gas, no approval. Velta only reads the
//   token balance over the public Robinhood Chain RPC. Nothing is held or moved.
// - One wallet per account and one account per wallet, so one wallet cannot
//   lift many accounts.
// - Nonces are single-use, tied to the account and the address, and expire.
// - Anti-flash: the balance must stay at or above the minimum for holdHours
//   before the tier applies, and it is re-read every recheckHours. A failed
//   re-read resets the clock.
// - Fail-closed: if the RPC cannot be read, the account gets the normal free
//   limit, never the holder limit.
// - The holder limit is clamped to the shared free-model pool, so it never
//   promises more than the upstream free tier can serve.
import crypto from 'node:crypto';
import { keccak256 } from './tools-keccak.js';
import { recoverAddress } from './evm-signer.js';
import { CHAINS } from './tools-chain.js';
import { FREE_LIMITS } from './policy.js';

export const VELTA_TOKEN = '0xb37c1b649cc8898bcef2dfc5172f7b36fa1d6504';
export const HOLDER_CHAIN = CHAINS.robinhood;
export const NONCE_TTL_SECONDS = 600;
const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v || '').trim());
const intEnv = (env, name, fallback, min, max) => {
  const n = Number(String(env[name] ?? '').trim());
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export function holderConfig(env = process.env) {
  const minRaw = String(env.VELTA_HOLDER_MIN ?? '').trim();
  const min = /^[1-9][0-9]{0,30}$/.test(minRaw) ? BigInt(minRaw) : null;
  const base = FREE_LIMITS.perAccountPerDay;
  return {
    enabled: truthy(env.VELTA_HOLDER_TIER) && min !== null,
    min, // whole tokens
    baseDaily: base,
    daily: intEnv(env, 'VELTA_HOLDER_DAILY', 30, base + 1, FREE_LIMITS.perDay),
    holdHours: intEnv(env, 'VELTA_HOLDER_HOLD_HOURS', 24, 1, 24 * 30),
    recheckHours: intEnv(env, 'VELTA_HOLDER_RECHECK_HOURS', 6, 1, 48),
  };
}

export function normalizeAddress(value) {
  const a = String(value || '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) {
    const e = new Error('address must be a 0x-prefixed 20-byte hex address');
    e.status = 400; e.code = 'invalid_address';
    throw e;
  }
  return a.toLowerCase();
}

export const newNonce = () => crypto.randomBytes(16).toString('hex');

// The exact text the wallet shows. It names the site, the chain, the account
// and the nonce, and says in plain words that nothing moves.
export function linkMessage({ address, userId, nonce, issuedAt }) {
  return [
    'www.usevelta.xyz wants you to link this wallet to your Velta account.',
    '',
    'This signature only proves you control the wallet. It sends no transaction, costs no gas and moves no funds. Velta only reads your $VELTA balance.',
    '',
    `Wallet: ${address}`,
    `Account: ${userId}`,
    `Chain ID: ${HOLDER_CHAIN.chain_id}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
  ].join('\n');
}

export function personalDigest(message) {
  const body = Buffer.from(message, 'utf8');
  return keccak256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`, 'utf8'), body]));
}

export function recoverPersonalSigner(message, signature) {
  const hex = String(signature || '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{130}$/.test(hex)) {
    const e = new Error('signature must be 65 bytes of hex'); e.status = 400; e.code = 'invalid_signature'; throw e;
  }
  const r = BigInt('0x' + hex.slice(0, 64));
  const s = BigInt('0x' + hex.slice(64, 128));
  let v = parseInt(hex.slice(128, 130), 16);
  if (v >= 27) v -= 27;
  const bad = () => { const e = new Error('signature is not valid'); e.status = 400; e.code = 'invalid_signature'; return e; };
  if (v !== 0 && v !== 1) throw bad();
  if (r <= 0n || r >= SECP_N || s <= 0n || s > SECP_N / 2n) throw bad(); // low-s only
  try {
    return recoverAddress(personalDigest(message), { r, s, yParity: v }).toLowerCase();
  } catch {
    throw bad();
  }
}

const word = (addr) => addr.replace(/^0x/, '').padStart(64, '0');

async function rpcCall(data, { fetchFn = fetch } = {}) {
  const res = await fetchFn(HOLDER_CHAIN.rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: VELTA_TOKEN, data }, 'latest'] }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`rpc http ${res.status}`);
  const j = await res.json();
  if (j.error || typeof j.result !== 'string' || !/^0x[0-9a-fA-F]*$/.test(j.result)) throw new Error('rpc error');
  return j.result === '0x' ? 0n : BigInt(j.result);
}

// Whole-token balance of $VELTA for an address (rounded down).
export async function readHolderBalance(address, deps = {}) {
  const a = normalizeAddress(address);
  const [raw, decimals] = await Promise.all([
    rpcCall('0x70a08231' + word(a), deps), // balanceOf(address)
    rpcCall('0x313ce567', deps), // decimals()
  ]);
  if (decimals > 36n) throw new Error('unexpected decimals');
  return raw / 10n ** decimals;
}

// Pure: given the stored row and the time, decide the tier.
// row: { address, ok, ok_since (ms), checked_at (ms) } or null.
export function evaluateHolder(row, now, cfg) {
  if (!cfg.enabled) return { active: false, reason: 'disabled', limit: cfg.baseDaily };
  if (!row || !row.address) return { active: false, reason: 'no_wallet', limit: cfg.baseDaily };
  if (!row.ok || !row.ok_since) return { active: false, reason: 'below_minimum', limit: cfg.baseDaily };
  const eligibleAt = Number(row.ok_since) + cfg.holdHours * 3600_000;
  if (now < eligibleAt) return { active: false, reason: 'holding_period', eligible_at: new Date(eligibleAt).toISOString(), limit: cfg.baseDaily };
  return { active: true, reason: 'holder', limit: cfg.daily };
}

export const needsRecheck = (row, now, cfg) =>
  !row?.checked_at || now - Number(row.checked_at) >= cfg.recheckHours * 3600_000;

// Apply one fresh balance reading to a row: keep ok_since while the balance
// stays at or above the minimum, reset it the moment it drops.
export function applyReading(row, balance, now, cfg) {
  const ok = balance >= cfg.min;
  return {
    ...row,
    ok,
    ok_since: ok ? (row?.ok && row?.ok_since ? Number(row.ok_since) : now) : null,
    checked_at: now,
    balance: balance.toString(),
  };
}

// The daily free limit for an account. Never throws: any error means the
// normal free limit (fail-closed).
export async function holderDailyLimit(userId, { env = process.env, store, readBalance = readHolderBalance, now = Date.now() } = {}) {
  const cfg = holderConfig(env);
  if (!cfg.enabled || !store) return cfg.baseDaily;
  try {
    let row = await store.getHolder(userId);
    if (!row) return cfg.baseDaily;
    if (needsRecheck(row, now, cfg)) {
      let balance;
      try { balance = await readBalance(row.address); } catch { return cfg.baseDaily; }
      row = applyReading(row, balance, now, cfg);
      await store.saveHolder(userId, row);
    }
    return evaluateHolder(row, now, cfg).limit;
  } catch {
    return cfg.baseDaily;
  }
}

// Velta vault ledger wiring — FAIL-CLOSED, server-side only.
//
// What this is: the billing flow (pre-charge -> execute -> settle actual,
// refund on execute failure) against an INJECTED chain client, plus pure
// helpers (exact micro-USD parsing, sha256 hashes, per-user daily cap,
// calldata descriptors) and the x402 challenge handler for
// app/api/v1/x402/route.js.
//
// What this is NOT: signing, broadcasting, top-up intake, or a live vault.
// - Default state is disabled. Vault ops run only when ALL of
//   VELTA_VAULT_ENABLED=1 (exactly "1"), a valid non-zero
//   VELTA_VAULT_ADDRESS, and VELTA_OPERATOR_KEY present (name/non-empty
//   check only — the value is never stored, returned, or logged) hold.
//   Anything missing or malformed -> every op throws `vault_disabled`.
// - Even fully env-configured, the chain-client factory below only builds
//   calldata descriptors { to, data, broadcast: false }. There is no
//   signer and no RPC send in this file, so runMeteredCall refuses to
//   execute against a descriptor-only client (`vault_signing_not_wired`)
//   rather than run a model call nobody actually pre-charged. A future,
//   separately reviewed signer may be injected as `chain`; tests inject
//   mocks. Wiring that signer, deploying VeltaVault, and opening top-ups
//   are operator decisions outside this module.
// - FEE is 0 forever (lib/policy.js): charged == actual upstream cost,
//   capped at the pre-charge; the difference is the settle-time refund.
// - The daily cap tracker and rate limiter are per-process floors, not
//   authoritative accounting. The contract / database must enforce caps
//   for real before any money moves; these stop one warm instance from
//   being hammered and make the flow testable.
// - Raw prompts never leave this module: only sha256 hashes (promptHash,
//   modelHash, callId) are handed to the chain client.
//
// VeltaVault ABI (v1 verified against contracts/src/VeltaVault.sol;
// re-verify against the deployed contract before any signer is wired —
// a different parameter type changes the selector):
//   preCharge(address user, bytes32 keyIdHash, uint256 amount, bytes32 callId)
//   settle(bytes32 callId, uint256 actualCost, bytes32 modelHash, bytes32 promptHash)
//   refund(bytes32 callId)
// Vault v2 (contracts/src/VeltaVaultV2.sol as landed 2026-12-17; NOT
// deployed, NOT pinned here — the live dashboard stays on the v1 address
// in lib/vault-indexer.js): per-user daily cap (default 2 USDG), a user
// operator allowance required for preCharge, 1h hold expiry +
// reclaimExpired, cancelWithdrawNonce(), revokeOperatorAllowance()
// (user) / revokeOperator() (owner), and settle allowed during a kill.
// Signatures in VAULT_ABI_SIGNATURES_V2 match that file exactly;
// selectors are computed with the existing keccak helper. User-signed
// v2 actions are descriptors for the USER's wallet only; nothing here
// signs for a user, the operator, or the owner.
// Amounts are USDG atomic units on Robinhood Chain 4663; USDG has 6
// decimals, so 1 atomic unit == 1 micro-USD in the ledger.
import crypto from 'node:crypto';
import { FEE, VAULT_SIGNING_WIRED, X402_SETTLEMENT_WIRED, policyErr, stableJson } from './policy.js';
import { USDG } from './payments-deposits.js';
import { createX402 } from './payments-x402.js';
import { createRateLimiter } from './tools-common.js';
import { functionSelector } from './tools-keccak.js';

export { createRateLimiter };
export const VAULT_CHAIN_ID = USDG.chainId; // 4663
export const VAULT_ASSET = USDG; // USDG 0x5fc5...d168, 6 decimals
export const DEFAULT_DAILY_CAP_MICRO = 2_000_000; // 2 USDG per USER per UTC day (v2 default; early phase operator decision). Server tracker is per user, never per keyId: fresh keyIds must not mint fresh cap.
export const HOLD_EXPIRY_SECONDS = 3600; // v2: a pre-charge hold expires after 1h, then reclaimExpired returns it
export const MAX_DAILY_CAP_MICRO = DEFAULT_DAILY_CAP_MICRO; // server never allows above the early-phase cap
export const MAX_X402_AMOUNT_MICRO = DEFAULT_DAILY_CAP_MICRO;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const err = policyErr;
const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : '');

// ---------------------------------------------------------------------------
// Exact money parsing (no float drift)
// ---------------------------------------------------------------------------

// Decimal USD string -> integer micro-USD via BigInt string math. A number
// input is first rendered with String(n) and must then match the same
// strict decimal grammar, so 0.1 -> 100000 exactly while float dust such
// as 0.30000000000000004, exponent forms, signs, commas, and >6 decimal
// places are all rejected instead of rounded.
export function usdToMicro(value, { allowZero = false, maxMicro = 1_000_000_000, field = 'amount' } = {}) {
  if (value === null || value === undefined || value === '') {
    if (allowZero) return 0;
    throw err(400, 'bad_amount', `${field} is required`);
  }
  const text = typeof value === 'number'
    ? (Number.isFinite(value) ? String(value) : '')
    : typeof value === 'string' ? value.trim() : '';
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!m) throw err(400, 'bad_amount', `${field} must be a non-negative decimal with at most 6 decimal places`);
  const micro = BigInt(m[1]) * 1_000_000n + BigInt((m[2] || '').padEnd(6, '0') || '0');
  if (micro === 0n && !allowZero) throw err(400, 'bad_amount', `${field} must be more than 0`);
  if (micro > BigInt(maxMicro)) throw err(400, 'limit_too_high', `${field} cannot exceed ${maxMicro} micro-USD`);
  return Number(micro); // bounded by maxMicro, always a safe integer here
}
export const usdToMicroExact = usdToMicro;

export function microToUsdString(micro) {
  if (!Number.isSafeInteger(micro) || micro < 0) throw err(400, 'bad_amount', 'micro must be a non-negative safe integer');
  const whole = Math.floor(micro / 1e6);
  const frac = String(micro % 1e6).padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

function assertMicro(value, field, { allowZero = false } = {}) {
  if (!Number.isSafeInteger(value) || value < 0 || (value === 0 && !allowZero)) {
    throw err(400, 'bad_amount', `${field} must be a ${allowZero ? 'non-negative' : 'positive'} safe integer (micro-USD)`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Hashes: sha256 only, domain-separated, raw prompt never returned
// ---------------------------------------------------------------------------

const sha256Bytes32 = (domain, data) =>
  `0x${crypto.createHash('sha256').update(`${domain}\0${data}`, 'utf8').digest('hex')}`;

export function normalizeBytes32(value, field = 'hash') {
  if (!BYTES32.test(value || '')) throw err(400, 'invalid', `${field} must be a 0x-prefixed 32-byte hex value`);
  return lower(value);
}
// Accept an already-computed bytes32 as-is; hash anything else under the
// field's domain so preCharge/settle/refund always agree on the encoding.
const ZERO_BYTES32 = `0x${'0'.repeat(64)}`;
const bytes32OrHash = (value, domain) => {
  if (BYTES32.test(value || '')) {
    if (lower(value) === ZERO_BYTES32) throw err(400, 'invalid', 'bytes32 id/hash must not be zero (the vault reverts ZeroId)');
    return lower(value);
  }
  return sha256Bytes32(domain, String(value ?? ''));
};

export function promptHash(input) {
  const data = typeof input === 'string' ? input
    : input && typeof input === 'object' ? stableJson(input)
    : null;
  if (data === null) throw err(400, 'invalid', 'promptHash input must be a string, messages array, or object');
  return sha256Bytes32('velta:vault:prompt:v1', data);
}

export function modelHash(modelId) {
  if (typeof modelId !== 'string') throw err(400, 'invalid', 'modelHash input must be a model id string');
  return sha256Bytes32('velta:vault:model:v1', modelId);
}

export function keyIdHash(keyId) {
  if (BYTES32.test(keyId || '')) {
    if (lower(keyId) === ZERO_BYTES32) throw err(400, 'invalid', 'keyId must not be zero bytes32');
    return lower(keyId);
  }
  if ((typeof keyId !== 'string' && typeof keyId !== 'number') || String(keyId).length === 0 || String(keyId).length > 200) {
    throw err(400, 'invalid', 'keyId must be a non-empty string or number up to 200 characters');
  }
  return sha256Bytes32('velta:vault:key:v1', String(keyId));
}

// Deterministic when an idempotency key / nonce is supplied (same call
// retried -> same callId, so the contract can reject a double pre-charge);
// otherwise 32 random bytes.
export function makeCallId({ user = '', keyId = '', idempotencyKey = null, nonce = null } = {}) {
  const seed = idempotencyKey ?? nonce;
  if (seed === null || seed === undefined || seed === '') {
    return `0x${crypto.randomBytes(32).toString('hex')}`;
  }
  return sha256Bytes32('velta:vault:call:v1', `${lower(user)}\0${keyIdHash(keyId || 'no-key')}\0${String(seed)}`);
}

// ---------------------------------------------------------------------------
// Env gate
// ---------------------------------------------------------------------------

const flagIsOne = (v) => String(v ?? '').trim() === '1';
const validVaultAddress = (v) => ADDRESS.test(String(v || '').trim()) && lower(String(v).trim()) !== ZERO_ADDRESS;
// Present-by-name-check only: report whether the name exists with a
// non-empty value. The value itself is never stored, returned, or logged,
// and nothing in this module can sign with it.
const operatorKeyPresent = (env) =>
  Object.prototype.hasOwnProperty.call(env, 'VELTA_OPERATOR_KEY')
  && typeof env.VELTA_OPERATOR_KEY === 'string'
  && env.VELTA_OPERATOR_KEY.trim().length > 0;

function dailyCapFromEnv(env) {
  const raw = String(env.VELTA_VAULT_DAILY_CAP_USDG ?? '').trim();
  if (!raw) return DEFAULT_DAILY_CAP_MICRO;
  try { return Math.min(usdToMicro(raw, { maxMicro: 1_000_000_000, field: 'VELTA_VAULT_DAILY_CAP_USDG' }), MAX_DAILY_CAP_MICRO); }
  catch { return DEFAULT_DAILY_CAP_MICRO; } // garbage env -> small default, never unlimited
}

// Allowlist gate for limited top-up phase. Fail-closed: empty/malformed
// env = nobody is allowlisted. Entries are EVM addresses, comma/space
// separated in VELTA_VAULT_ALLOWLIST. This gate alone never opens
// deposits: checkTopUpAllowed also requires the external-audit flag.
export function vaultAllowlist(env = process.env) {
  const raw = String(env?.VELTA_VAULT_ALLOWLIST ?? '');
  const out = new Set();
  for (const part of raw.split(/[\s,]+/)) {
    const a = part.trim().toLowerCase();
    if (ADDRESS.test(a) && a !== ZERO_ADDRESS) out.add(a);
  }
  return out;
}
export function isAllowlisted(user, env = process.env) {
  return ADDRESS.test(user || '') && vaultAllowlist(env).has(lower(user));
}
// Top-up opening conditions, ALL required, checked in order. Public
// deposits stay closed until an external audit passes
// (VELTA_VAULT_AUDIT_PASSED=1, set only after that audit), then only
// allowlisted addresses may top up (VELTA_VAULT_TOPUP_ENABLED=1).
export function checkTopUpAllowed(user, env = process.env) {
  const reasons = [];
  if (!flagIsOne(env?.VELTA_VAULT_AUDIT_PASSED)) reasons.push('external_audit_not_passed');
  if (!flagIsOne(env?.VELTA_VAULT_TOPUP_ENABLED)) reasons.push('topup_not_enabled');
  if (!isAllowlisted(user, env)) reasons.push('not_allowlisted');
  if (flagIsOne(env?.VELTA_VAULT_KILL_SWITCH)) reasons.push('kill_switch_on');
  return { allowed: reasons.length === 0, reasons, fee: FEE };
}
export function assertTopUpAllowed(user, env = process.env) {
  const check = checkTopUpAllowed(user, env);
  if (!check.allowed) {
    const e = err(403, 'topup_closed', `Velta top-up is closed (${check.reasons.join(', ')})`);
    e.reasons = check.reasons;
    throw e;
  }
  return check;
}
// Server kill switch (VELTA_VAULT_KILL_SWITCH=1): blocks new pre-charges
// before execute. It never blocks settle/refund/withdraw paths: v2
// allows settle during a kill on-chain, and refund/reclaim stay open,
// so held funds are never stranded by a pause. (v1 paused settle
// on-chain during a kill; the server still attempts settle/refund and
// surfaces a revert for reconciliation rather than guessing.)
export const vaultKillSwitchOn = (env = process.env) => flagIsOne(env?.VELTA_VAULT_KILL_SWITCH);

export function vaultConfig(env = process.env) {
  const reasons = [];
  if (!flagIsOne(env.VELTA_VAULT_ENABLED)) reasons.push('VELTA_VAULT_ENABLED_not_1');
  const vaultAddress = validVaultAddress(env.VELTA_VAULT_ADDRESS) ? lower(String(env.VELTA_VAULT_ADDRESS).trim()) : null;
  if (!vaultAddress) reasons.push('VELTA_VAULT_ADDRESS_missing_or_invalid');
  const keyPresent = operatorKeyPresent(env);
  if (!keyPresent) reasons.push('VELTA_OPERATOR_KEY_not_present');
  return {
    enabled: reasons.length === 0,
    reasons,
    chainId: VAULT_CHAIN_ID,
    asset: USDG.address,
    assetDecimals: USDG.decimals,
    vaultAddress,
    operatorKeyPresent: keyPresent,
    dailyCapMicro: dailyCapFromEnv(env),
    dailyCapPerUserMicro: dailyCapFromEnv(env), // v2 name; same server cap
    dailyCapScope: 'user',
    holdExpirySeconds: HOLD_EXPIRY_SECONDS,
    fee: FEE,
    signingWired: VAULT_SIGNING_WIRED,
    broadcastWired: VAULT_SIGNING_WIRED,
    topupsEnabled: false, // never from config alone: see checkTopUpAllowed (audit + allowlist)
    killSwitch: vaultKillSwitchOn(env),
    allowlistSize: vaultAllowlist(env).size,
    auditPassed: flagIsOne(env.VELTA_VAULT_AUDIT_PASSED),
  };
}

function assertVaultEnabled(config) {
  // Re-validate the shape, not just the flag: a hand-built {enabled:true}
  // object without a vault address / operator-key presence does not open
  // the gate. Only vaultConfig(env) output (or an exact equivalent) passes.
  if (!config?.enabled || !validVaultAddress(config.vaultAddress) || config.operatorKeyPresent !== true) {
    throw err(403, 'vault_disabled', 'Velta vault ledger is disabled');
  }
  return config;
}

// ---------------------------------------------------------------------------
// Per-USER daily cap (2 USDG default, v2) + rate limiter (tools-common pattern)
// ---------------------------------------------------------------------------

export function checkDailyCap({ spentMicro = 0, amountMicro, capMicro = DEFAULT_DAILY_CAP_MICRO } = {}) {
  assertMicro(spentMicro, 'spentMicro', { allowZero: true });
  assertMicro(amountMicro, 'amountMicro', { allowZero: true });
  assertMicro(capMicro, 'capMicro');
  return {
    allowed: spentMicro + amountMicro <= capMicro,
    scope: 'user',
    capMicro, spentMicro, amountMicro,
    remainingMicro: Math.max(0, capMicro - spentMicro),
    remainingAfterMicro: capMicro - spentMicro - amountMicro,
  };
}

export function assertDailyCap(args) {
  const check = checkDailyCap(args);
  if (!check.allowed) {
    const e = err(402, 'user_daily_cap_reached',
      `This user daily cap of ${microToUsdString(check.capMicro)} USDG cannot cover this request`);
    e.legacyCode = 'key_daily_cap_reached'; // pre-v2 name, for log correlation only
    e.cap = check;
    throw e;
  }
  return check;
}

// In-memory, per-process. Reservations count against the cap immediately
// (parallel calls cannot each spend the full cap). Cap accounting mirrors
// the v2 contract: preCharge adds the full estimate to the USER's daily spend
// and settle/refund do NOT give cap space back, so commit() keeps the
// estimate counted; release() frees space only for a hold that never
// pre-charged on-chain (pre-charge failure / descriptor abort). Buckets
// are UTC days, matching the contract's block.timestamp / 86400.
export function createDailyCapTracker({ capMicro = DEFAULT_DAILY_CAP_MICRO, now = () => Date.now() } = {}) {
  assertMicro(capMicro, 'capMicro');
  const buckets = new Map(); // `${utcDay}|${userAddress}` -> totalMicro (held + settled)
  const day = () => new Date(now()).toISOString().slice(0, 10);
  // Per user, NOT per keyId (v2): the bucket key is the validated user
  // address, so rotating/minting keyIds cannot reset the cap. Anything
  // that is not a non-zero EVM address fails closed instead of silently
  // bucketing under a key label.
  const bucketUser = (user) => {
    if (!ADDRESS.test(user || '') || lower(user) === ZERO_ADDRESS) {
      throw err(400, 'invalid', 'daily cap is per user: user must be a non-zero EVM address');
    }
    return lower(user);
  };
  const bucketKey = (user) => `${day()}|${bucketUser(user)}`;
  function prune() {
    const today = day();
    for (const k of buckets.keys()) if (!k.startsWith(`${today}|`)) buckets.delete(k);
  }
  return {
    capMicro,
    scope: 'user',
    spentMicro(user) { prune(); return buckets.get(bucketKey(user)) || 0; },
    check(user, amountMicro, capOverride) {
      return checkDailyCap({ spentMicro: this.spentMicro(user), amountMicro, capMicro: capOverride ?? capMicro });
    },
    reserve(user, amountMicro, capOverride) {
      assertMicro(amountMicro, 'amountMicro');
      prune();
      const key = bucketKey(user);
      assertDailyCap({ spentMicro: buckets.get(key) || 0, amountMicro, capMicro: capOverride ?? capMicro });
      buckets.set(key, (buckets.get(key) || 0) + amountMicro);
      return { key, user: bucketUser(user), amountMicro, finalized: false };
    },
    commit(reservation, actualMicro) {
      if (!reservation || reservation.finalized) return false; // never double-adjust
      assertMicro(actualMicro, 'actualMicro', { allowZero: true });
      reservation.finalized = true;
      // No cap space returns: the contract counted the full pre-charge.
      // (Expiry/reclaim likewise does not restore same-day cap space.)
      return true;
    },
    release(reservation) {
      if (!reservation || reservation.finalized) return false;
      reservation.finalized = true;
      buckets.set(reservation.key, Math.max(0, (buckets.get(reservation.key) || 0) - reservation.amountMicro));
      return true;
    },
  };
}

const sharedCapTracker = createDailyCapTracker();
const sharedRateLimiter = createRateLimiter();
export function vaultRateLimit(key, { limit = 20, windowMs = 60_000 } = {}) {
  return sharedRateLimiter(`vault|${key}`, { limit, windowMs });
}

// ---------------------------------------------------------------------------
// Minimal ABI encoding for operator + v2 user calls (descriptors only)
// ---------------------------------------------------------------------------

export const VAULT_ABI_SIGNATURES_V1 = Object.freeze({
  preCharge: 'preCharge(address,bytes32,uint256,bytes32)',
  settle: 'settle(bytes32,uint256,bytes32,bytes32)',
  refund: 'refund(bytes32)',
});
// v2 signatures, exact against contracts/src/VeltaVaultV2.sol:
//   setOperatorAllowance(uint256 amount, uint256 expiry)  user-signed
//   revokeOperatorAllowance()                             user-signed
//   cancelWithdrawNonce()  (bumps caller's nonce)         user-signed
//   reclaimExpired(bytes32 callId)                        anyone
//   revokeOperator()                                      OWNER-only
export const VAULT_ABI_SIGNATURES_V2 = Object.freeze({
  setOperatorAllowance: 'setOperatorAllowance(uint256,uint256)',
  revokeOperatorAllowance: 'revokeOperatorAllowance()',
  reclaimExpired: 'reclaimExpired(bytes32)',
  cancelWithdrawNonce: 'cancelWithdrawNonce()',
  revokeOperator: 'revokeOperator()',
});
export const VAULT_ABI_SIGNATURES = Object.freeze({
  ...VAULT_ABI_SIGNATURES_V1, ...VAULT_ABI_SIGNATURES_V2,
});
const selectorsOf = (sigs) => Object.freeze(Object.fromEntries(
  Object.entries(sigs).map(([name, sig]) => [name, functionSelector(sig)]),
));
export const VAULT_SELECTORS = selectorsOf(VAULT_ABI_SIGNATURES);
export const VAULT_SELECTORS_V1 = selectorsOf(VAULT_ABI_SIGNATURES_V1);
export const VAULT_SELECTORS_V2 = selectorsOf(VAULT_ABI_SIGNATURES_V2);

const wordAddress = (address) => {
  if (!ADDRESS.test(address || '')) throw err(400, 'invalid', 'user must be an EVM address');
  return lower(address).slice(2).padStart(64, '0');
};
const wordUint = (value, field) => {
  assertMicro(value, field, { allowZero: true });
  return BigInt(value).toString(16).padStart(64, '0');
};
const wordBytes32 = (hex) => hex.slice(2);
// Full uint256 word for v2 amounts/nonces: safe-integer number, BigInt,
// or decimal string; anything else (floats, signs, overflow) fails closed.
const wordUint256 = (value, field, { allowZero = false } = {}) => {
  let v;
  if (typeof value === 'bigint') v = value;
  else if (Number.isSafeInteger(value)) v = BigInt(value);
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) v = BigInt(value.trim());
  else throw err(400, 'bad_amount', `${field} must be a non-negative integer`);
  if (v < 0n || (v === 0n && !allowZero) || v >= (1n << 256n)) {
    throw err(400, 'bad_amount', `${field} must be ${allowZero ? 'a non-negative' : 'a positive'} uint256`);
  }
  return v.toString(16).padStart(64, '0');
};

export function encodePreChargeCalldata({ user, keyId, amountMicro, callId } = {}) {
  assertMicro(amountMicro, 'amountMicro');
  return VAULT_SELECTORS.preCharge
    + wordAddress(user)
    + wordBytes32(keyIdHash(keyId))
    + wordUint(amountMicro, 'amountMicro')
    + wordBytes32(bytes32OrHash(callId, 'velta:vault:call:v1'));
}

export function encodeSettleCalldata({ callId, actualCostMicro, actualMicro, modelHash: mh, promptHash: ph } = {}) {
  const actual = actualCostMicro ?? actualMicro;
  assertMicro(actual, 'actualCostMicro', { allowZero: true });
  return VAULT_SELECTORS.settle
    + wordBytes32(bytes32OrHash(callId, 'velta:vault:call:v1'))
    + wordUint(actual, 'actualCostMicro')
    + wordBytes32(bytes32OrHash(mh, 'velta:vault:model:v1'))
    + wordBytes32(bytes32OrHash(ph, 'velta:vault:prompt:v1'));
}

export function encodeRefundCalldata({ callId } = {}) {
  return VAULT_SELECTORS.refund + wordBytes32(bytes32OrHash(callId, 'velta:vault:call:v1'));
}

// v2: the user grants the operator a gross allowance (session budget)
// that preCharge draws against, valid strictly before `expiry` (unix
// seconds). SETS the remaining allowance to exactly amount (replaces,
// never adds). Zero amount is valid (allowance off, expiry may be 0);
// a positive amount with a missing/past expiry reverts on-chain
// (InvalidAllowanceExpiry), so the encoder fails closed on it too.
export function encodeSetOperatorAllowanceCalldata({
  amountMicro, allowanceMicro, amount, expiry, expirySeconds, expiresAt,
} = {}) {
  const value = amountMicro ?? allowanceMicro ?? amount;
  const exp = expiry ?? expirySeconds ?? expiresAt;
  const amountWord = wordUint256(value, 'allowanceMicro', { allowZero: true });
  if (BigInt(`0x${amountWord}`) > 0n) {
    const expiryWord = wordUint256(exp, 'expiry');
    if (BigInt(`0x${expiryWord}`) <= BigInt(Math.floor(Date.now() / 1000))) {
      throw err(400, 'invalid', 'expiry must be a future unix timestamp (seconds) for a positive allowance');
    }
    return VAULT_SELECTORS.setOperatorAllowance + amountWord + expiryWord;
  }
  return VAULT_SELECTORS.setOperatorAllowance + amountWord
    + wordUint256(exp ?? 0, 'expiry', { allowZero: true });
}

// v2: user instantly stops all future pre-charges against them.
export function encodeRevokeOperatorAllowanceCalldata() {
  return VAULT_SELECTORS.revokeOperatorAllowance;
}

// v2: return an expired (1h) hold to the user. Anyone may call it;
// funds go to the hold's user, never the caller.
export function encodeReclaimExpiredCalldata({ callId } = {}) {
  return VAULT_SELECTORS.reclaimExpired + wordBytes32(bytes32OrHash(callId, 'velta:vault:call:v1'));
}

// v2: user bumps their withdraw nonce, invalidating every outstanding
// signed withdrawal. Takes no argument on-chain.
export function encodeCancelWithdrawNonceCalldata() {
  return VAULT_SELECTORS.cancelWithdrawNonce;
}

// v2: OWNER revokes the operator entirely (operator becomes address(0)).
// Not a user action — signerRole 'owner' on the descriptor.
export function encodeRevokeOperatorCalldata() {
  return VAULT_SELECTORS.revokeOperator;
}

// Chain-client factory. Disabled unless the env gate is complete; even
// then it ONLY constructs calldata descriptors. Signing/broadcast are not
// wired anywhere in this codebase — a descriptor moving no funds must
// never be mistaken for a pre-charge, which is why every descriptor says
// broadcast:false / signingWired:false and runMeteredCall aborts on one.
export function createVaultChainClient(env = process.env, config = vaultConfig(env)) {
  // signerRole is part of the safety contract: preCharge/settle/refund
  // are operator calls; setOperatorAllowance/revokeOperatorAllowance/
  // cancelWithdrawNonce are USER calls (msg.sender must be the user),
  // revokeOperator is OWNER-only, and reclaimExpired returns a hold to
  // its user whoever calls it. User/owner descriptors must only ever be
  // handed to that wallet to sign — the server cannot sign them. All
  // remain broadcast:false descriptors.
  const descriptor = (method, data, { callId = null, signerRole = 'operator' } = {}) => ({
    to: config.vaultAddress,
    data,
    value: '0',
    chainId: VAULT_CHAIN_ID,
    method,
    callId: callId === null || callId === undefined
      ? null
      : bytes32OrHash(callId, 'velta:vault:call:v1'),
    signerRole,
    broadcast: false,
    signingWired: false,
    descriptor: true,
  });
  const gated = (fn) => (args = {}) => { assertVaultEnabled(config); return fn(args); };
  const client = {
    enabled: !!config.enabled,
    broadcasts: false,
    signingWired: false,
    vaultAddress: config.vaultAddress,
    chainId: VAULT_CHAIN_ID,
    preCharge: gated((a) => descriptor('preCharge', encodePreChargeCalldata(a), { callId: a.callId })),
    settle: gated((a) => descriptor('settle', encodeSettleCalldata(a), { callId: a.callId })),
    refund: gated((a) => descriptor('refund', encodeRefundCalldata(a), { callId: a.callId })),
    setOperatorAllowance: gated((a) => descriptor(
      'setOperatorAllowance', encodeSetOperatorAllowanceCalldata(a), { signerRole: 'user' })),
    reclaimExpired: gated((a) => descriptor(
      'reclaimExpired', encodeReclaimExpiredCalldata(a), { callId: a.callId, signerRole: 'any' })),
    cancelWithdrawNonce: gated((a) => descriptor(
      'cancelWithdrawNonce', encodeCancelWithdrawNonceCalldata(a), { signerRole: 'user' })),
    revokeOperatorAllowance: gated((a) => descriptor(
      'revokeOperatorAllowance', encodeRevokeOperatorAllowanceCalldata(a), { signerRole: 'user' })),
    revokeOperator: gated((a) => descriptor(
      'revokeOperator', encodeRevokeOperatorCalldata(a), { signerRole: 'owner' })),
  };
  client.describePreCharge = client.preCharge;
  client.describeSettle = client.settle;
  client.describeRefund = client.refund;
  client.describeSetOperatorAllowance = client.setOperatorAllowance;
  client.describeReclaimExpired = client.reclaimExpired;
  client.describeCancelWithdrawNonce = client.cancelWithdrawNonce;
  client.describeRevokeOperatorAllowance = client.revokeOperatorAllowance;
  client.describeRevokeOperator = client.revokeOperator;
  return client;
}

// ---------------------------------------------------------------------------
// Billing flow: pre-charge -> execute -> settle actual (refund on failure)
// ---------------------------------------------------------------------------

const isDescriptorOnly = (r) => !!r && typeof r === 'object' && (r.broadcast === false || r.descriptor === true);

export async function runMeteredCall({
  user, keyId, estimateMicro, execute, chain,
  env = process.env, config = null,
  model = '', prompt = null, messages = null,
  promptHash: givenPromptHash = null, modelHash: givenModelHash = null,
  callId: givenCallId = null, idempotencyKey = null, nonce = null,
  actualMicro: actualSpec = null,
  dailyCapTracker = null, capMicro = null,
  operatorAllowanceMicro = null, operatorAllowanceExpiry = null, checkOperatorAllowance = null,
  rateLimit: rateLimitOpts = null,
} = {}) {
  const cfg = assertVaultEnabled(config || vaultConfig(env));
  if (vaultKillSwitchOn(env)) throw err(503, 'vault_killed', 'Velta vault kill switch is on; new calls are paused, refund/withdraw stay open');
  // When an allowlist is configured, only listed users may spend from the
  // ledger (limited phase). No allowlist configured = billing gate above
  // still applies; top-up remains separately closed (checkTopUpAllowed).
  if (vaultAllowlist(env).size > 0 && !isAllowlisted(user, env)) {
    throw err(403, 'not_allowlisted', 'This address is not on the Velta vault allowlist');
  }
  if (!ADDRESS.test(user || '') || lower(user) === ZERO_ADDRESS) throw err(400, 'invalid', 'user must be a non-zero EVM address');
  const keyHash = keyIdHash(keyId); // also validates keyId
  assertMicro(estimateMicro, 'estimateMicro');
  if (typeof execute !== 'function') throw err(400, 'invalid', 'execute must be a function');
  const client = chain || createVaultChainClient(env, cfg);
  for (const m of ['preCharge', 'settle', 'refund']) {
    if (typeof client[m] !== 'function') throw err(500, 'vault_chain_not_configured', `chain client is missing ${m}()`);
  }
  const pHash = givenPromptHash ? normalizeBytes32(givenPromptHash, 'promptHash')
    : promptHash(prompt ?? messages ?? '');
  const mHash = givenModelHash ? normalizeBytes32(givenModelHash, 'modelHash') : modelHash(model ?? '');
  const callId = givenCallId ? bytes32OrHash(givenCallId, 'velta:vault:call:v1')
    : makeCallId({ user, keyId, idempotencyKey, nonce });
  const vaultState = (status, extra = {}) => ({
    callId, status, user: lower(user), keyIdHash: keyHash,
    estimateMicro, promptHash: pHash, modelHash: mHash, feeMicro: 0, fee: FEE,
    dailyCapScope: 'user', holdExpirySeconds: HOLD_EXPIRY_SECONDS, ...extra,
  });

  if (rateLimitOpts !== false) {
    const limiter = rateLimitOpts?.limiter || sharedRateLimiter;
    limiter(`vault|${lower(user)}|${keyHash}`, {
      limit: rateLimitOpts?.limit ?? 20,
      windowMs: rateLimitOpts?.windowMs ?? 60_000,
    });
  }

  // v2 allowance gate, when the caller supplies the user's remaining
  // operator allowance (number, or an async/sync checker): preCharge
  // would revert on-chain without it, so fail here before cap/chain/
  // execute. Not supplied = not guessed; the contract remains the
  // enforcer and signing is not wired either way.
  let allowanceMicro = operatorAllowanceMicro;
  let allowanceExpiry = operatorAllowanceExpiry;
  if (typeof checkOperatorAllowance === 'function') {
    const checked = await checkOperatorAllowance({ user: lower(user), estimateMicro });
    if (checked && typeof checked === 'object') {
      allowanceMicro = checked.amountMicro ?? checked.allowanceMicro ?? checked.amount ?? null;
      allowanceExpiry = checked.expiry ?? checked.expirySeconds ?? allowanceExpiry;
    } else allowanceMicro = checked;
  }
  if (allowanceExpiry !== null && allowanceExpiry !== undefined) {
    assertMicro(allowanceExpiry, 'operatorAllowanceExpiry', { allowZero: true });
    if (allowanceExpiry <= Math.floor(Date.now() / 1000)) {
      const e = err(403, 'operator_allowance_expired',
        'The user operator allowance has expired; setOperatorAllowance is a user-signed action');
      e.vault = vaultState('allowance_expired', { operatorAllowanceExpiry: allowanceExpiry });
      throw e;
    }
  }
  if (allowanceMicro !== null && allowanceMicro !== undefined) {
    assertMicro(allowanceMicro, 'operatorAllowanceMicro', { allowZero: true });
    if (allowanceMicro < estimateMicro) {
      const e = err(403, 'operator_allowance_insufficient',
        'The user operator allowance cannot cover this request; setOperatorAllowance is a user-signed action');
      e.vault = vaultState('allowance_insufficient', { operatorAllowanceMicro: allowanceMicro });
      throw e;
    }
  }

  // Cap hold first: an over-cap call never reaches the chain or execute.
  // Per USER (v2), not per keyId.
  const tracker = dailyCapTracker || sharedCapTracker;
  const reservation = tracker.reserve(user, estimateMicro, capMicro ?? cfg.dailyCapMicro);

  let preChargeResult;
  try {
    preChargeResult = await client.preCharge({ user: lower(user), keyId, keyIdHash: keyHash, amountMicro: estimateMicro, callId, operatorAllowanceMicro: allowanceMicro ?? null, holdExpirySeconds: HOLD_EXPIRY_SECONDS });
  } catch (e) {
    tracker.release(reservation);
    if (e?.code === 'vault_disabled') throw e;
    const wrapped = err(e?.status || 502, 'vault_precharge_failed', 'Vault pre-charge failed; the call was not executed and nothing was charged');
    wrapped.vault = vaultState('precharge_failed');
    wrapped.causeCode = e?.code || null;
    throw wrapped;
  }
  if (isDescriptorOnly(preChargeResult)) {
    // Env is configured but no signer exists: the descriptor moved no
    // funds, so executing now would be an unpaid call. Fail closed.
    tracker.release(reservation);
    const e = err(503, 'vault_signing_not_wired',
      'Vault signing/broadcast is not wired; only a calldata descriptor was built, so the call was not executed');
    e.descriptor = preChargeResult;
    e.vault = vaultState('not_precharged');
    throw e;
  }

  let result;
  try {
    result = await execute({ callId, promptHash: pHash, modelHash: mHash, estimateMicro });
  } catch (executeErr) {
    let refundResult;
    try {
      refundResult = await client.refund({ callId, reason: 'execute_failed' });
      if (isDescriptorOnly(refundResult)) throw err(503, 'vault_signing_not_wired', 'refund was only a descriptor');
    } catch (refundErr) {
      // Hold stays counted against the cap; a human/operator reconciles.
      // Settle is never attempted after a failed execute.
      const e = err(500, 'vault_refund_failed',
        'The call failed and the vault refund also failed; this callId needs operator reconciliation');
      e.vault = vaultState('refund_failed', { needsReconciliation: true });
      e.causeCode = executeErr?.code || null;
      e.refundErrorCode = refundErr?.code || null;
      throw e;
    }
    tracker.commit(reservation, estimateMicro); // pre-charge counted against the cap, refund or not
    const e = executeErr instanceof Error ? executeErr : err(502, 'execute_failed', 'The call failed (no charge)');
    e.vault = vaultState('refunded', { chargedMicro: 0, refundedMicro: estimateMicro });
    throw e;
  }

  let actual;
  try {
    actual = typeof actualSpec === 'function' ? await actualSpec(result)
      : actualSpec !== null && actualSpec !== undefined ? actualSpec
      : result?.actualMicro ?? result?.actualCostMicro ?? result?.costMicro ?? estimateMicro;
    assertMicro(actual, 'actualMicro', { allowZero: true });
  } catch {
    // Executed, but the cost is unreadable: guessing a settle amount (or
    // refunding a delivered call) are both wrong. Surface for reconcile;
    // settle/refund are not attempted, so nothing can double-charge.
    const e = err(500, 'vault_settle_failed',
      'The call executed but its actual cost was invalid; this callId needs operator reconciliation');
    e.vault = vaultState('settle_failed', { needsReconciliation: true });
    e.result = result;
    throw e;
  }
  const chargedMicro = Math.min(actual, estimateMicro); // never above the pre-charge; fee is 0

  let settleResult;
  try {
    settleResult = await client.settle({ callId, actualCostMicro: chargedMicro, modelHash: mHash, promptHash: pHash });
    if (isDescriptorOnly(settleResult)) throw err(503, 'vault_signing_not_wired', 'settle was only a descriptor');
  } catch (settleErr) {
    // Exactly one settle attempt was made. No retry, no refund: either
    // could double-charge / double-refund if the first settle actually
    // landed. The estimate stays held against the daily cap until an
    // operator reconciles this callId.
    const e = err(500, 'vault_settle_failed',
      'The call executed but vault settlement failed; it was not retried or refunded and needs operator reconciliation');
    e.vault = vaultState('settle_failed', {
      needsReconciliation: true, actualMicro: actual, chargedMicro,
    });
    e.result = result;
    e.causeCode = settleErr?.code || null;
    throw e;
  }

  tracker.commit(reservation, chargedMicro);
  return {
    result,
    ...vaultState('settled', {
      actualMicro: actual,
      chargedMicro,
      refundedMicro: estimateMicro - chargedMicro,
      cappedAtPreCharge: actual > estimateMicro,
    }),
    preCharge: preChargeResult ?? null,
    settle: settleResult ?? null,
  };
}

// ---------------------------------------------------------------------------
// x402 challenge handler (app/api/v1/x402/route.js is a thin wrapper)
// ---------------------------------------------------------------------------
// Gate (gap 3, test/allowlist mode only): VELTA_X402_ENABLED=1 AND
// VELTA_X402_TEST_ENABLED=1 AND VELTA_VAULT_ADDRESS exactly the pinned v2
// vault (payTo) AND the operator test wallet on VELTA_VAULT_ALLOWLIST.
// Public x402 is off: env alone, without test mode + allowlist, is
// 403 x402_disabled. The EIP-712 domain extra {name, version} must come
// from VELTA_X402_DOMAIN_NAME / VELTA_X402_DOMAIN_VERSION — USDG
// version() reverts on 4663, so the version is never guessed; missing
// extra is 500 not_configured, no challenge.
// A payment proof header is structurally validated; only a structurally
// valid proof from the allowlisted operator payer, with a durable nonce
// store + test settler injected by the route (lib/vault-billing.js
// settleX402TestPayment), settles — through the vault ledger test path,
// simulated/mocked, broadcast:false, signatureVerified:false. Without
// that injection the answer stays 402 settleable:false. Nothing public
// ever settles here.
export const X402_OPERATOR_ADDRESS = '0xe781ce8577fccE85092C8F324FC071E0d169Fcb6'.toLowerCase();

export function x402Config(env = process.env) {
  const reasons = [];
  if (!flagIsOne(env.VELTA_X402_ENABLED)) reasons.push('VELTA_X402_ENABLED_not_1');
  if (!flagIsOne(env.VELTA_X402_TEST_ENABLED)) reasons.push('VELTA_X402_TEST_ENABLED_not_1');
  const vaultAddress = validVaultAddress(env.VELTA_VAULT_ADDRESS) ? lower(String(env.VELTA_VAULT_ADDRESS).trim()) : null;
  if (!vaultAddress) reasons.push('VELTA_VAULT_ADDRESS_missing_or_invalid');
  else if (vaultAddress !== '0x824beb7d1b6690ea1b8362b085d29c0b66d59248') {
    reasons.push('VELTA_VAULT_ADDRESS_not_pinned_v2');
  }
  if (!vaultAllowlist(env).has(X402_OPERATOR_ADDRESS)) reasons.push('operator_not_in_test_allowlist');
  if (vaultKillSwitchOn(env)) reasons.push('kill_switch_on');
  const domainName = String(env.VELTA_X402_DOMAIN_NAME ?? '').trim() || null;
  const domainVersion = String(env.VELTA_X402_DOMAIN_VERSION ?? '').trim() || null;
  return {
    enabled: reasons.length === 0, reasons, vaultAddress,
    domainName, domainVersion, extraConfigured: !!(domainName && domainVersion),
    testMode: true, publicEnabled: false,
    settleable: X402_SETTLEMENT_WIRED, // public settlement: never wired
  };
}

export function validateVaultProofHeader(headerValue, requirements) {
  const bad = (reason) => ({
    kind: 'vault_ledger_proof', structurallyValid: false,
    signatureVerified: false, settleable: false, settled: false, reason,
  });
  if (typeof headerValue !== 'string' || !headerValue || headerValue.length > 16384) return bad('malformed_header');
  let proof;
  try { proof = JSON.parse(Buffer.from(headerValue, 'base64').toString('utf8')); }
  catch { return bad('malformed_header'); }
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return bad('malformed');
  if (!BYTES32.test(proof.callId || '')) return bad('malformed_call_id');
  const payer = proof.payer ?? proof.user;
  if (!ADDRESS.test(payer || '')) return bad('malformed_payer');
  if (String(proof.amountMicro) !== String(requirements.amount)) return bad('wrong_amount');
  const vault = proof.vault ?? proof.payTo;
  if (vault !== undefined && lower(vault) !== lower(requirements.payTo)) return bad('wrong_vault');
  if (proof.txHash !== undefined && !BYTES32.test(proof.txHash)) return bad('malformed_tx_hash');
  return {
    kind: 'vault_ledger_proof', structurallyValid: true,
    signatureVerified: false, settleable: false, settled: false,
    reason: 'structure only: vault proof is not verified on-chain and x402 settlement is not wired',
    callId: lower(proof.callId), payer: lower(payer), amountMicro: Number(requirements.amount),
  };
}

function x402AmountMicro(candidates) {
  const micros = [];
  for (const [kind, value] of candidates) {
    if (value === null || value === undefined || value === '') continue;
    if (kind === 'micro') {
      const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value)
        : typeof value === 'string' && /^\d+$/.test(value.trim()) ? value.trim() : null;
      if (text === null) throw err(400, 'bad_amount', 'amountMicro must be a positive integer (micro-USD)');
      const micro = BigInt(text);
      if (micro <= 0n) throw err(400, 'bad_amount', 'amountMicro must be more than 0');
      if (micro > BigInt(MAX_X402_AMOUNT_MICRO)) {
        throw err(400, 'limit_too_high', `amountMicro cannot exceed ${MAX_X402_AMOUNT_MICRO} micro-USD`);
      }
      micros.push(Number(micro));
    } else {
      micros.push(usdToMicro(value, { maxMicro: MAX_X402_AMOUNT_MICRO, field: 'amount' }));
    }
  }
  if (!micros.length) throw err(400, 'amount_required', 'amountMicro (or amount in USD) is required; there is no default price');
  if (new Set(micros).size > 1) throw err(400, 'bad_amount', 'amountMicro and amount disagree');
  return micros[0];
}

const x402Error = (status, code, message, headers = {}) => ({
  status, headers, body: { error: { code, message } },
});

export async function handleX402Request(req, env = process.env, { rateLimitKey = 'x402', nonceStore = null, settleTestPayment = null } = {}) {
  try {
    sharedRateLimiter(`x402|${rateLimitKey}`, { limit: 60, windowMs: 60_000 });
  } catch (e) {
    return x402Error(429, 'rate_limited', 'Rate limit reached; try again in a minute',
      e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {});
  }
  const cfg = x402Config(env);
  if (!cfg.enabled) return x402Error(403, 'x402_disabled', 'x402 payments are disabled');
  if (!cfg.extraConfigured) {
    return x402Error(500, 'not_configured',
      'VELTA_X402_DOMAIN_NAME and VELTA_X402_DOMAIN_VERSION must be verified and set; the EIP-712 domain is never guessed');
  }

  let url;
  try { url = new URL(req.url); } catch { return x402Error(400, 'invalid', 'bad request URL'); }
  const candidates = [
    ['micro', url.searchParams.get('amountMicro')],
    ['usd', url.searchParams.get('amountUsd') ?? url.searchParams.get('amount')],
  ];
  let description = url.searchParams.get('description') || undefined;
  if (req.method === 'POST') {
    const text = await req.text().catch(() => '');
    if (text) {
      if (Buffer.byteLength(text, 'utf8') > 16 * 1024) return x402Error(413, 'request_too_large', 'Request body too large');
      let body;
      try { body = JSON.parse(text); } catch { return x402Error(400, 'invalid_json', 'Request body must be valid JSON'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return x402Error(400, 'invalid', 'JSON object required');
      for (const k of Object.keys(body)) {
        if (!['amountMicro', 'amountUsd', 'amount', 'description'].includes(k)) {
          return x402Error(400, 'unsupported_field', `Field ${k} is not supported`);
        }
      }
      candidates.push(['micro', body.amountMicro], ['usd', body.amountUsd ?? body.amount]);
      if (typeof body.description === 'string') description = body.description;
    }
  }

  let amountMicro;
  try { amountMicro = x402AmountMicro(candidates); }
  catch (e) { return x402Error(e.status || 400, e.code || 'bad_amount', e.message); }

  const appUrl = String(env.APP_URL ?? '').trim().replace(/\/$/, '');
  const resourceUrl = `${appUrl || url.origin}/api/v1/x402`;
  const x402 = createX402({ enabled: true });
  let challenge;
  try {
    challenge = x402.buildChallenge({
      resourceUrl,
      description: description || 'Velta vault-metered call (x402 operator test mode; public settlement is not wired)',
      amountMicro,
      payTo: cfg.vaultAddress,
      extra: { name: cfg.domainName, version: cfg.domainVersion },
    });
  } catch (e) {
    return x402Error(e.status || 500, e.code || 'not_configured', e.message);
  }

  const paymentHeader = req.headers.get('payment-signature') || req.headers.get('x-payment');
  const vaultProofHeader = req.headers.get('x-velta-vault-proof');
  if (paymentHeader || vaultProofHeader) {
    let validation;
    let auth = null;
    if (paymentHeader) {
      try {
        const payload = x402.decodePaymentHeader(paymentHeader);
        auth = payload?.payload?.authorization || null;
        validation = { kind: 'x402_payment_payload', ...x402.validatePaymentPayload(payload, challenge.requirements), settled: false };
      } catch {
        validation = {
          kind: 'x402_payment_payload', structurallyValid: false,
          signatureVerified: false, settleable: false, settled: false, reason: 'malformed_header',
        };
      }
    } else {
      validation = validateVaultProofHeader(vaultProofHeader, challenge.requirements);
    }
    // Test-mode settlement (gap 3): only a structurally valid x402 proof
    // from the allowlisted operator payer, with the route injecting a
    // durable nonce store + the vault-ledger test settler. The settler
    // consumes the nonce atomically before settling, so replay is 409.
    // Signature stays unverified (domain version unproven) and nothing
    // broadcasts; without injection this stays a plain 402.
    if (validation.structurallyValid && validation.kind === 'x402_payment_payload'
      && typeof settleTestPayment === 'function' && nonceStore) {
      if (lower(validation.payer) !== X402_OPERATOR_ADDRESS || !isAllowlisted(validation.payer, env)) {
        validation = { ...validation, settleable: false, settled: false, reason: 'operator_test_only' };
      } else if (await nonceStore.seen({ payer: validation.payer, nonce: validation.nonce })) {
        return x402Error(409, 'nonce_replay', 'x402 nonce was already consumed');
      } else {
        try {
          const settled = await settleTestPayment({
            payer: validation.payer, nonce: validation.nonce, amountMicro,
            validBefore: Number(auth?.validBefore) || null,
          });
          return {
            status: 200,
            headers: {},
            body: {
              paid: true, testMode: true, simulated: settled.simulated === true,
              broadcast: false, signatureVerified: false,
              payment_validation: { ...validation, settleable: true, settled: true },
              settlement: settled,
            },
          };
        } catch (e) {
          if (e?.code === 'nonce_replay') return x402Error(409, 'nonce_replay', 'x402 nonce was already consumed');
          return x402Error(e?.status || 502, e?.code || 'x402_test_settle_failed',
            'x402 test settlement failed; nothing was broadcast');
        }
      }
    }
    // Otherwise nothing is settled and no resource is served as paid:
    // the answer stays 402 with the honest validation.
    return {
      status: 402,
      headers: challenge.headers,
      body: { ...challenge.body, payment_validation: validation },
    };
  }

  return { status: 402, headers: challenge.headers, body: challenge.body };
}

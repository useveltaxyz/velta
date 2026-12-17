// Velta vault billing — OPERATOR TEST MODE ONLY, fail-closed, no broadcast.
//
// Gap 2/3/8 server wiring (2026-12-17). What this wires:
//   auth binding (account <-> wallet <-> api key) -> durable journal ->
//   allowance/cap/balance checks -> preCharge -> execute -> settle/refund
//   -> receipt-proof verification, plus the x402 test-mode nonce store and
//   settle-through-the-same-ledger-path helper.
//
// What this deliberately does NOT do:
// - No signer and no broadcast exist in this codebase. The default chain
//   client is a staticCall simulator: preCharge is proven with a real
//   eth_call from the operator address (read-only, moves nothing), and
//   settle/refund are validated against the journal hold ("shadow"
//   simulation — the hold does not exist on-chain without a broadcast, so
//   an eth_call settle would revert HoldNotActive and prove nothing).
//   A future isolated signer service (never a key in the web env, audit
//   packet P-H6) may be injected as `chain`; tests inject mocks. An
//   injected chain that claims broadcast:true is refused unless the caller
//   also passes allowBroadcastChain AND the env carries
//   VELTA_VAULT_BROADCAST_ENABLED=1 — which nothing sets today.
// - Public billing/top-up stays closed. This module only ever charges the
//   operator's own test wallet (the sole test-allowlist entry), and only
//   when every env gate below is explicitly set. The external-audit flag
//   (VELTA_VAULT_AUDIT_PASSED) still gates public top-up separately in
//   lib/vault-ledger.js checkTopUpAllowed; audit was skipped by operator
//   decision, so that flag stays unset and top-up stays closed.
// - VELTA_OPERATOR_KEY present in the web env BLOCKS test mode: the
//   operator key must never live in Vercel env (signer isolation).
//
// Env gates for operator test billing (ALL required, exact "1"):
//   VELTA_VAULT_ENABLED=1
//   VELTA_VAULT_BILLING_TEST_ENABLED=1
//   VELTA_VAULT_ADDRESS=<pinned v2 vault, exact>
//   VELTA_VAULT_ALLOWLIST=<operator address> (test allowlist, gap 8)
//   DATABASE_URL present (durable journal; value never echoed)
//   kill switches off (VELTA_VAULT_KILL_SWITCH, VELTA_KILL_SWITCH)
//   VELTA_OPERATOR_KEY absent
// x402 test mode additionally: VELTA_X402_ENABLED=1,
//   VELTA_X402_TEST_ENABLED=1, VELTA_X402_DOMAIN_NAME/VERSION verified.
import crypto from 'node:crypto';
import { DEPLOYED_VAULT_ADDRESS, FEE, policyErr } from './policy.js';
import {
  encodePreChargeCalldata, encodeRefundCalldata, encodeSettleCalldata,
  isAllowlisted, keyIdHash, makeCallId, modelHash, promptHash,
  vaultAllowlist, vaultKillSwitchOn, DEFAULT_DAILY_CAP_MICRO,
} from './vault-ledger.js';
import { decodeVaultLog, vaultRpcUrlFromEnv, VAULT_OPERATOR } from './vault-indexer.js';
import { USDG } from './payments-deposits.js';
import { createRateLimiter } from './tools-common.js';
import { functionSelector } from './tools-keccak.js';

export const OPERATOR_ADDRESS = VAULT_OPERATOR; // 0xe781…fcb6, public
export const VAULT_ADDRESS = DEPLOYED_VAULT_ADDRESS; // pinned v2
export const CHAIN_ID = 4663;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const err = policyErr;
const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : '');
const flagOne = (env, k) => String(env?.[k] ?? '').trim() === '1';
const present = (env, k) => typeof env?.[k] === 'string' && env[k].trim().length > 0;
const globalKillOn = (env) => /^(1|true|yes|on)$/i.test(String(env?.VELTA_KILL_SWITCH ?? '').trim());

// ---------------------------------------------------------------------------
// Config gates
// ---------------------------------------------------------------------------

export function billingTestConfig(env = process.env) {
  const reasons = [];
  if (!flagOne(env, 'VELTA_VAULT_ENABLED')) reasons.push('VELTA_VAULT_ENABLED_not_1');
  if (!flagOne(env, 'VELTA_VAULT_BILLING_TEST_ENABLED')) reasons.push('VELTA_VAULT_BILLING_TEST_ENABLED_not_1');
  if (lower(String(env?.VELTA_VAULT_ADDRESS ?? '').trim()) !== VAULT_ADDRESS) {
    reasons.push('VELTA_VAULT_ADDRESS_not_pinned_v2');
  }
  const allowlist = vaultAllowlist(env);
  if (!allowlist.has(OPERATOR_ADDRESS)) reasons.push('operator_not_in_test_allowlist');
  if (!present(env, 'DATABASE_URL')) reasons.push('DATABASE_URL_missing_durable_journal_required');
  if (vaultKillSwitchOn(env) || globalKillOn(env)) reasons.push('kill_switch_on');
  if (present(env, 'VELTA_OPERATOR_KEY')) reasons.push('operator_key_must_not_be_in_web_env');
  return {
    enabled: reasons.length === 0,
    reasons,
    mode: 'operator_test_only',
    chainId: CHAIN_ID,
    vaultAddress: VAULT_ADDRESS,
    asset: USDG.address,
    assetSymbol: USDG.symbol,
    operatorAddress: OPERATOR_ADDRESS,
    allowlistSize: allowlist.size,
    broadcastEnabled: flagOne(env, 'VELTA_VAULT_BROADCAST_ENABLED'),
    publicBillingEnabled: false, // never from this module
    topupsEnabled: false, // audit flag + checkTopUpAllowed govern that
    auditPassed: flagOne(env, 'VELTA_VAULT_AUDIT_PASSED'),
    fee: FEE,
  };
}

export function x402TestConfig(env = process.env) {
  const base = billingTestConfig(env);
  const reasons = [...base.reasons];
  if (!flagOne(env, 'VELTA_X402_ENABLED')) reasons.push('VELTA_X402_ENABLED_not_1');
  if (!flagOne(env, 'VELTA_X402_TEST_ENABLED')) reasons.push('VELTA_X402_TEST_ENABLED_not_1');
  const domainName = String(env?.VELTA_X402_DOMAIN_NAME ?? '').trim() || null;
  const domainVersion = String(env?.VELTA_X402_DOMAIN_VERSION ?? '').trim() || null;
  if (!domainName || !domainVersion) reasons.push('x402_domain_extra_not_verified');
  return {
    ...base, enabled: reasons.length === 0, reasons, domainName, domainVersion,
    network: `eip155:${CHAIN_ID}`, publicX402Enabled: false,
  };
}

function assertBillingTestEnabled(env) {
  const cfg = billingTestConfig(env);
  if (!cfg.enabled) {
    const e = err(403, 'vault_billing_test_disabled',
      `Velta vault billing test mode is disabled (${cfg.reasons.join(', ')})`);
    e.reasons = cfg.reasons;
    throw e;
  }
  return cfg;
}

// ---------------------------------------------------------------------------
// Auth binding: account <-> wallet <-> api key (audit packet P-H3)
// ---------------------------------------------------------------------------

// The charged wallet must be the wallet bound to the authenticated account,
// the api key must belong to that account and be active, and in test mode
// the wallet must be the operator test wallet on the allowlist. Anything
// else fails closed before journal/chain/execute.
export function assertAuthBinding({ account, apiKey, wallet, env = process.env } = {}) {
  const fail = (code, msg) => { throw err(403, code, msg); };
  if (!account?.id) fail('auth_binding_missing', 'Authenticated account is required');
  if (!ADDRESS.test(wallet || '')) fail('auth_binding_missing', 'Charged wallet must be an EVM address');
  const bound = lower(account.wallet || '');
  if (!bound) fail('wallet_not_bound', 'No wallet is bound to this account; wallet linking is not live');
  if (bound !== lower(wallet)) fail('wallet_binding_mismatch', 'Charged wallet is not the wallet bound to this account');
  if (!apiKey?.id || apiKey.user_id !== account.id) fail('key_binding_mismatch', 'API key does not belong to this account');
  if (apiKey.status && apiKey.status !== 'active') fail('key_not_active', 'API key is not active');
  if (lower(wallet) !== OPERATOR_ADDRESS) {
    fail('operator_test_only', 'Vault billing test mode only charges the operator test wallet');
  }
  if (!isAllowlisted(wallet, env)) fail('not_allowlisted', 'Wallet is not on the vault test allowlist');
  return { accountId: account.id, wallet: lower(wallet), keyId: apiKey.id };
}

// ---------------------------------------------------------------------------
// Durable journal (DB) + in-memory twin for tests
// ---------------------------------------------------------------------------
// State machine: begun -> precharged -> settled | refunded | failed.
// Every transition is journaled BEFORE the next chain step, begin() is
// idempotent on callId, and a duplicate begin with different amounts is a
// conflict, never a second charge. Rows live in vault_billing_journal
// (lib/accounts-schema.js); the DB impl takes a query(text, params)->rows
// function so the route passes Neon and tests pass PGlite/a fake.

export const JOURNAL_STATES = ['begun', 'precharged', 'settled', 'refunded', 'failed'];

function journalEntry(row) {
  if (!row) return null;
  const n = (v) => (v === null || v === undefined ? null : Number(v));
  return {
    callId: lower(row.call_id ?? row.callId),
    accountId: row.account_id ?? row.accountId,
    wallet: lower(row.wallet),
    keyId: row.key_id ?? row.keyId,
    estimateMicro: n(row.estimate_micro ?? row.estimateMicro),
    actualMicro: n(row.actual_micro ?? row.actualMicro),
    chargedMicro: n(row.charged_micro ?? row.chargedMicro),
    status: row.status,
    simulated: row.simulated === true || row.simulated === 't',
    receipt: typeof row.receipt === 'string' ? JSON.parse(row.receipt) : (row.receipt ?? null),
    reason: row.reason ?? null,
  };
}

export function createDbJournal(query) {
  if (typeof query !== 'function') throw err(500, 'journal_not_configured', 'Durable journal query function is required');
  return {
    durable: true,
    async begin(e) {
      const rows = await query(
        `INSERT INTO vault_billing_journal
           (call_id, account_id, wallet, key_id, estimate_micro, status, simulated)
         VALUES ($1,$2,$3,$4,$5,'begun',$6)
         ON CONFLICT (call_id) DO NOTHING RETURNING *`,
        [e.callId, e.accountId, e.wallet, e.keyId, e.estimateMicro, !!e.simulated],
      );
      if (rows.length) return { created: true, entry: journalEntry(rows[0]) };
      const existing = await this.get(e.callId);
      return { created: false, entry: existing };
    },
    async get(callId) {
      const rows = await query(`SELECT * FROM vault_billing_journal WHERE call_id=$1`, [lower(callId)]);
      return journalEntry(rows[0]);
    },
    async transition(callId, fromStates, to, patch = {}) {
      const rows = await query(
        `UPDATE vault_billing_journal SET status=$3,
           actual_micro=COALESCE($4, actual_micro),
           charged_micro=COALESCE($5, charged_micro),
           receipt=COALESCE($6::jsonb, receipt),
           reason=COALESCE($7, reason), updated_at=now()
         WHERE call_id=$1 AND status = ANY($2::text[]) RETURNING *`,
        [lower(callId), fromStates, to,
          patch.actualMicro ?? null, patch.chargedMicro ?? null,
          patch.receipt ? JSON.stringify(patch.receipt) : null, patch.reason ?? null],
      );
      return journalEntry(rows[0]);
    },
    // Gross pre-charged today (UTC) for cap accounting across instances:
    // begun/precharged/settled/refunded all counted, mirroring the
    // contract (settle/refund do not restore same-day cap space).
    async spentTodayMicro(wallet) {
      const rows = await query(
        `SELECT COALESCE(SUM(estimate_micro),0)::bigint AS s FROM vault_billing_journal
         WHERE wallet=$1 AND status <> 'failed'
           AND (created_at AT TIME ZONE 'UTC')::date = (now() AT TIME ZONE 'UTC')::date`,
        [lower(wallet)],
      );
      return Number(rows[0]?.s || 0);
    },
  };
}

export function createMemoryJournal() {
  const rows = new Map();
  return {
    durable: false, // tests only; the route always uses the DB journal
    async begin(e) {
      const existing = rows.get(lower(e.callId));
      if (existing) return { created: false, entry: { ...existing } };
      const entry = {
        callId: lower(e.callId), accountId: e.accountId, wallet: lower(e.wallet),
        keyId: e.keyId, estimateMicro: e.estimateMicro, actualMicro: null,
        chargedMicro: null, status: 'begun', simulated: !!e.simulated,
        receipt: null, reason: null, createdAt: Date.now(),
      };
      rows.set(entry.callId, entry);
      return { created: true, entry: { ...entry } };
    },
    async get(callId) {
      const r = rows.get(lower(callId));
      return r ? { ...r } : null;
    },
    async transition(callId, fromStates, to, patch = {}) {
      const r = rows.get(lower(callId));
      if (!r || !fromStates.includes(r.status)) return null;
      r.status = to;
      if (patch.actualMicro !== undefined) r.actualMicro = patch.actualMicro;
      if (patch.chargedMicro !== undefined) r.chargedMicro = patch.chargedMicro;
      if (patch.receipt !== undefined) r.receipt = patch.receipt;
      if (patch.reason !== undefined) r.reason = patch.reason;
      return { ...r };
    },
    async spentTodayMicro(wallet) {
      const day = new Date().toISOString().slice(0, 10);
      let s = 0;
      for (const r of rows.values()) {
        if (r.wallet === lower(wallet) && r.status !== 'failed'
          && new Date(r.createdAt).toISOString().slice(0, 10) === day) s += r.estimateMicro;
      }
      return s;
    },
  };
}

// x402 nonce replay store: atomic consume, durable in DB (x402_nonces).
export function createDbNonceStore(query) {
  if (typeof query !== 'function') throw err(500, 'journal_not_configured', 'Durable nonce store query function is required');
  return {
    durable: true,
    async consume({ payer, nonce, amountMicro, expiresAt }) {
      const rows = await query(
        `INSERT INTO x402_nonces (payer, nonce, amount_micro, expires_at)
         VALUES ($1,$2,$3,to_timestamp($4)) ON CONFLICT (payer, nonce) DO NOTHING RETURNING payer`,
        [lower(payer), lower(nonce), amountMicro, expiresAt],
      );
      return rows.length > 0;
    },
    async seen({ payer, nonce }) {
      const rows = await query(`SELECT 1 AS x FROM x402_nonces WHERE payer=$1 AND nonce=$2`,
        [lower(payer), lower(nonce)]);
      return rows.length > 0;
    },
  };
}

export function createMemoryNonceStore() {
  const used = new Set();
  return {
    durable: false,
    async consume({ payer, nonce }) {
      const k = `${lower(payer)}:${lower(nonce)}`;
      if (used.has(k)) return false;
      used.add(k);
      return true;
    },
    async seen({ payer, nonce }) { return used.has(`${lower(payer)}:${lower(nonce)}`); },
  };
}

// ---------------------------------------------------------------------------
// Receipt proof verification (audit packet P-H4, test-mode scope)
// ---------------------------------------------------------------------------

// Verify a raw on-chain log is the pinned vault's event for this call:
// emitting address, topic, callId, user and amount must all match. This is
// the proof a future broadcast path must check before journaling settled.
export function verifyVaultEventProof(log, { event, callId, user, amountMicro, chargedMicro } = {}) {
  const decoded = decodeVaultLog(log, { vaultAddress: VAULT_ADDRESS });
  const bad = (reason) => ({ verified: false, reason });
  if (!decoded) return bad('not_a_pinned_vault_event');
  if (decoded.type !== event) return bad('wrong_event');
  if (callId && decoded.callId !== lower(callId)) return bad('wrong_call_id');
  if (user && decoded.user !== lower(user)) return bad('wrong_user');
  if (event === 'PreCharged' || event === 'Refunded') {
    if (amountMicro !== undefined && decoded.amount !== BigInt(amountMicro)) return bad('wrong_amount');
  }
  if (event === 'Settled') {
    if (amountMicro !== undefined && decoded.held !== BigInt(amountMicro)) return bad('wrong_held_amount');
    if (chargedMicro !== undefined && decoded.cost !== BigInt(chargedMicro)) return bad('wrong_charged_amount');
    if (decoded.held !== decoded.cost + decoded.refunded) return bad('settled_arithmetic_mismatch');
  }
  return {
    verified: true, event: decoded.type, txHash: decoded.txHash,
    blockNumber: decoded.blockNumber, logIndex: decoded.logIndex,
  };
}

// Verify a chain-client receipt (simulated or mock/signer) matches the
// journaled intent exactly. A receipt claiming a broadcast txHash in
// simulation mode, or vice versa, is refused — modes never blur.
export function verifyChainReceipt(receipt, { method, callId, user, amountMicro, simulated }) {
  const bad = (reason) => ({ verified: false, reason });
  if (!receipt || typeof receipt !== 'object') return bad('missing_receipt');
  if (receipt.method !== method) return bad('wrong_method');
  if (lower(receipt.callId || '') !== lower(callId)) return bad('wrong_call_id');
  if (receipt.user !== undefined && lower(receipt.user) !== lower(user)) return bad('wrong_user');
  if (receipt.amountMicro !== undefined && receipt.amountMicro !== amountMicro) return bad('wrong_amount');
  if (receipt.vault !== undefined && lower(receipt.vault) !== VAULT_ADDRESS) return bad('wrong_vault');
  if (receipt.chainId !== undefined && receipt.chainId !== CHAIN_ID) return bad('wrong_chain');
  if (simulated) {
    if (receipt.simulated !== true || receipt.broadcast !== false) return bad('simulation_not_labelled');
    if (receipt.txHash) return bad('simulated_receipt_claims_tx');
  } else if (!BYTES32.test(receipt.txHash || '')) {
    return bad('missing_tx_hash');
  }
  return { verified: true, simulated: !!simulated, method };
}

// ---------------------------------------------------------------------------
// staticCall simulator chain client (default; read-only eth_call)
// ---------------------------------------------------------------------------

const wordAddress = (a) => lower(a).slice(2).padStart(64, '0');
const READ_SIGS = {
  balances: 'balances(address)',
  allowanceRemaining: 'allowanceRemaining(address)',
  operatorAllowance: 'operatorAllowance(address)',
  spentTodayByUser: 'spentTodayByUser(address)',
  dailyCapPerUser: 'dailyCapPerUser()',
  killSwitch: 'killSwitch()',
  operator: 'operator()',
};

export function createSimulatedVaultChain({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const rpcUrl = vaultRpcUrlFromEnv(env);
  let rpcId = 0;
  async function ethCall({ from, data }) {
    let res;
    try {
      res = await fetchImpl(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: ++rpcId, method: 'eth_call',
          params: [{ ...(from ? { from } : {}), to: VAULT_ADDRESS, data }, 'latest'],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch { throw err(502, 'vault_rpc_failed', 'Vault RPC request failed'); }
    const text = await res.text().catch(() => '');
    if (text.length > 1024 * 1024) throw err(502, 'vault_rpc_failed', 'Vault RPC request failed');
    let json;
    try { json = JSON.parse(text); } catch { throw err(502, 'vault_rpc_failed', 'Vault RPC request failed'); }
    if (json.error) {
      const e = err(502, 'vault_simulation_reverted', 'Vault staticCall simulation reverted; nothing was broadcast');
      e.rpcErrorCode = json.error.code ?? null; // code only, never provider text
      throw e;
    }
    if (typeof json.result !== 'string') throw err(502, 'vault_rpc_failed', 'Vault RPC request failed');
    return json.result;
  }
  const words = (hex) => {
    if (!/^0x([0-9a-fA-F]{64})+$/.test(hex || '')) throw err(502, 'vault_rpc_failed', 'Vault RPC request failed');
    return hex.slice(2).match(/.{64}/g).map((w) => BigInt(`0x${w}`));
  };
  const readUint = async (sig, user) => Number(words(await ethCall({
    data: functionSelector(sig) + (user ? wordAddress(user) : ''),
  }))[0]);

  return {
    simulated: true,
    broadcasts: false,
    signingWired: false,
    vaultAddress: VAULT_ADDRESS,
    chainId: CHAIN_ID,
    // Allowance/cap/balance/kill/operator reads the billing flow checks
    // before any preCharge simulation.
    async readAccountState(user) {
      const [balanceMicro, allowanceMicro, spentTodayMicro, dailyCapMicro, kill, operatorWord] =
        await Promise.all([
          readUint(READ_SIGS.balances, user),
          readUint(READ_SIGS.allowanceRemaining, user),
          readUint(READ_SIGS.spentTodayByUser, user),
          readUint(READ_SIGS.dailyCapPerUser),
          readUint(READ_SIGS.killSwitch),
          ethCall({ data: functionSelector(READ_SIGS.operator) }),
        ]);
      const expiryWords = words(await ethCall({
        data: functionSelector(READ_SIGS.operatorAllowance) + wordAddress(user),
      }));
      return {
        balanceMicro, allowanceMicro,
        allowanceExpiry: Number(expiryWords[1] ?? 0n),
        spentTodayMicro, dailyCapMicro,
        killSwitch: kill !== 0,
        operator: `0x${operatorWord.slice(-40).toLowerCase()}`,
      };
    },
    async preCharge({ user, keyId, amountMicro, callId }) {
      const data = encodePreChargeCalldata({ user, keyId, amountMicro, callId });
      await ethCall({ from: OPERATOR_ADDRESS, data }); // staticCall only
      return {
        method: 'preCharge', callId: lower(callId), user: lower(user), amountMicro,
        vault: VAULT_ADDRESS, chainId: CHAIN_ID,
        simulated: true, broadcast: false, simulation: 'eth_call_staticcall', data,
      };
    },
    // Shadow simulation: the hold exists only in the journal (nothing was
    // broadcast), so settle/refund validate amounts/callId locally and
    // label themselves honestly instead of faking an eth_call proof.
    async settle({ callId, actualCostMicro, heldMicro, user, modelHash: mh, promptHash: ph }) {
      if (!Number.isSafeInteger(actualCostMicro) || actualCostMicro < 0
        || (heldMicro !== undefined && actualCostMicro > heldMicro)) {
        throw err(400, 'bad_amount', 'settle actual cost exceeds the held amount');
      }
      return {
        method: 'settle', callId: lower(callId), user: lower(user || ''),
        amountMicro: actualCostMicro, vault: VAULT_ADDRESS, chainId: CHAIN_ID,
        simulated: true, broadcast: false, simulation: 'shadow_journal_hold',
        data: encodeSettleCalldata({
          callId, actualCostMicro,
          modelHash: mh || modelHash(''), promptHash: ph || promptHash(''),
        }),
      };
    },
    async refund({ callId, amountMicro, user }) {
      return {
        method: 'refund', callId: lower(callId), user: lower(user || ''),
        amountMicro, vault: VAULT_ADDRESS, chainId: CHAIN_ID,
        simulated: true, broadcast: false, simulation: 'shadow_journal_hold',
        data: encodeRefundCalldata({ callId }),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Billing flow: journal -> checks -> preCharge -> execute -> settle/refund
// ---------------------------------------------------------------------------

const sharedLimiter = createRateLimiter();

export async function runVaultBillingTest({
  account, apiKey, wallet, estimateMicro, execute,
  env = process.env, chain = null, journal = null,
  model = '', prompt = null, idempotencyKey = null,
  actualMicro: actualSpec = null, allowBroadcastChain = false,
  rateLimit: rateLimitOpts = null, nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  const cfg = assertBillingTestEnabled(env);
  const binding = assertAuthBinding({ account, apiKey, wallet, env });
  if (!Number.isSafeInteger(estimateMicro) || estimateMicro <= 0) {
    throw err(400, 'bad_amount', 'estimateMicro must be a positive safe integer (micro-USD)');
  }
  if (estimateMicro > DEFAULT_DAILY_CAP_MICRO) {
    throw err(400, 'limit_too_high', `estimateMicro cannot exceed the ${DEFAULT_DAILY_CAP_MICRO} micro daily cap`);
  }
  if (typeof execute !== 'function') throw err(400, 'invalid', 'execute must be a function');
  if (!journal || typeof journal.begin !== 'function' || typeof journal.transition !== 'function') {
    throw err(500, 'journal_not_configured', 'A durable journal is required before any vault billing step');
  }
  const client = chain || createSimulatedVaultChain({ env });
  const simulated = client.simulated === true && client.broadcasts !== true;
  if (!simulated && !(allowBroadcastChain && cfg.broadcastEnabled)) {
    throw err(403, 'vault_broadcast_not_enabled',
      'Broadcast vault billing is not enabled; only the staticCall simulator or a mock chain may run');
  }
  for (const m of ['preCharge', 'settle', 'refund']) {
    if (typeof client[m] !== 'function') throw err(500, 'vault_chain_not_configured', `chain client is missing ${m}()`);
  }

  if (rateLimitOpts !== false) {
    const limiter = rateLimitOpts?.limiter || sharedLimiter;
    limiter(`vault-billing-test|${binding.accountId}|${binding.wallet}`, {
      limit: rateLimitOpts?.limit ?? 10, windowMs: rateLimitOpts?.windowMs ?? 60_000,
    });
  }

  const keyHash = keyIdHash(apiKey.id);
  const pHash = promptHash(prompt ?? '');
  const mHash = modelHash(model ?? '');
  const callId = makeCallId({
    user: binding.wallet, keyId: apiKey.id,
    idempotencyKey: idempotencyKey || `auto-${crypto.randomBytes(16).toString('hex')}`,
  });

  // Journal first: the intent is durable before any chain step, and a
  // retry with the same idempotency key replays the journaled outcome
  // instead of charging twice.
  const { created, entry } = await journal.begin({
    callId, accountId: binding.accountId, wallet: binding.wallet,
    keyId: apiKey.id, estimateMicro, simulated,
  });
  if (!created) {
    if (entry.accountId !== binding.accountId || entry.wallet !== binding.wallet
      || entry.keyId !== apiKey.id || entry.estimateMicro !== estimateMicro) {
      throw err(409, 'idempotency_conflict', 'Idempotency key was already used with different billing parameters');
    }
    if (entry.status === 'settled' || entry.status === 'refunded') {
      return { replayed: true, status: entry.status, callId, chargedMicro: entry.chargedMicro,
        estimateMicro, simulated: entry.simulated, broadcast: false, feeMicro: 0, fee: FEE };
    }
    throw err(409, 'billing_in_progress',
      `This callId is journaled as ${entry.status}; reconcile it before retrying`);
  }

  const failJournal = async (reason) => {
    await journal.transition(callId, ['begun', 'precharged'], 'failed', { reason }).catch(() => null);
  };

  try {
    // Allowance / cap / balance / kill / operator checks against live
    // chain state when the client can read it (simulator does; mocks may
    // inject readAccountState). Journal spend is added so parallel test
    // calls cannot each pass against the same on-chain spent figure.
    if (typeof client.readAccountState === 'function') {
      const state = await client.readAccountState(binding.wallet);
      if (state.operator && lower(state.operator) !== OPERATOR_ADDRESS) {
        throw err(503, 'operator_mismatch', 'On-chain operator is not the pinned operator address');
      }
      if (state.killSwitch) throw err(503, 'vault_killed', 'Vault kill switch is on on-chain');
      if (state.allowanceExpiry && state.allowanceExpiry <= nowSeconds) {
        throw err(403, 'operator_allowance_expired', 'The operator allowance has expired; setOperatorAllowance is a user-signed action');
      }
      if (state.allowanceMicro < estimateMicro) {
        throw err(403, 'operator_allowance_insufficient', 'The operator allowance cannot cover this request');
      }
      if (state.balanceMicro < estimateMicro) {
        throw err(402, 'insufficient_vault_balance', 'Vault balance cannot cover this request');
      }
      const journalSpent = typeof journal.spentTodayMicro === 'function'
        ? await journal.spentTodayMicro(binding.wallet) : 0;
      const cap = Math.min(state.dailyCapMicro || DEFAULT_DAILY_CAP_MICRO, DEFAULT_DAILY_CAP_MICRO);
      // journalSpent includes this call (begun); on-chain spent does not
      // include simulated holds, so take the max of the two views.
      if (Math.max(state.spentTodayMicro, journalSpent) > cap
        || state.spentTodayMicro + estimateMicro > cap) {
        throw err(402, 'user_daily_cap_reached', 'This user daily cap cannot cover this request');
      }
    }

    const preReceipt = await client.preCharge({
      user: binding.wallet, keyId: apiKey.id, keyIdHash: keyHash, amountMicro: estimateMicro, callId,
    });
    const preProof = verifyChainReceipt(preReceipt, {
      method: 'preCharge', callId, user: binding.wallet, amountMicro: estimateMicro, simulated,
    });
    if (!preProof.verified) throw err(502, 'receipt_proof_failed', `preCharge receipt proof failed (${preProof.reason})`);
    const moved = await journal.transition(callId, ['begun'], 'precharged', { receipt: preReceipt });
    if (!moved) throw err(409, 'journal_conflict', 'Journal state changed under this call; reconcile before retrying');

    let result;
    try {
      result = await execute({ callId, promptHash: pHash, modelHash: mHash, estimateMicro });
    } catch (executeErr) {
      const refundReceipt = await client.refund({ callId, amountMicro: estimateMicro, user: binding.wallet });
      const refundProof = verifyChainReceipt(refundReceipt, {
        method: 'refund', callId, user: binding.wallet, amountMicro: estimateMicro, simulated,
      });
      if (!refundProof.verified) {
        await failJournal('refund_proof_failed');
        throw err(500, 'vault_refund_failed', 'Execute failed and refund proof failed; reconcile this callId');
      }
      await journal.transition(callId, ['precharged'], 'refunded',
        { chargedMicro: 0, actualMicro: 0, receipt: refundReceipt });
      const e = executeErr instanceof Error ? executeErr : err(502, 'execute_failed', 'The call failed (no charge)');
      e.vault = { callId, status: 'refunded', chargedMicro: 0, refundedMicro: estimateMicro, simulated, broadcast: false };
      throw e;
    }

    const actual = typeof actualSpec === 'function' ? await actualSpec(result)
      : actualSpec !== null && actualSpec !== undefined ? actualSpec
      : result?.actualMicro ?? result?.actualCostMicro ?? result?.costMicro ?? estimateMicro;
    if (!Number.isSafeInteger(actual) || actual < 0) {
      await failJournal('actual_cost_invalid');
      throw err(500, 'vault_settle_failed', 'Actual cost was invalid; reconcile this callId, nothing was settled');
    }
    const chargedMicro = Math.min(actual, estimateMicro); // fee 0, never above hold
    const settleReceipt = await client.settle({
      callId, actualCostMicro: chargedMicro, heldMicro: estimateMicro,
      user: binding.wallet, modelHash: mHash, promptHash: pHash,
    });
    const settleProof = verifyChainReceipt(settleReceipt, {
      method: 'settle', callId, user: binding.wallet, amountMicro: chargedMicro, simulated,
    });
    if (!settleProof.verified) {
      await failJournal('settle_proof_failed');
      throw err(500, 'vault_settle_failed', `Settle receipt proof failed (${settleProof.reason}); reconcile this callId`);
    }
    await journal.transition(callId, ['precharged'], 'settled',
      { actualMicro: actual, chargedMicro, receipt: settleReceipt });
    return {
      result, callId, status: 'settled', wallet: binding.wallet, keyIdHash: keyHash,
      estimateMicro, actualMicro: actual, chargedMicro,
      refundedMicro: estimateMicro - chargedMicro,
      cappedAtPreCharge: actual > estimateMicro,
      promptHash: pHash, modelHash: mHash, feeMicro: 0, fee: FEE,
      simulated, broadcast: false,
      preCharge: preReceipt, settle: settleReceipt,
      receiptProof: { preCharge: preProof, settle: settleProof },
    };
  } catch (e) {
    if (e?.vault?.status === 'refunded') throw e;
    // Pre-execute failures release the journal hold as failed; failures
    // after preCharge keep needsReconciliation visible via the journal.
    const current = await journal.get(callId).catch(() => null);
    if (current?.status === 'begun') await failJournal(e.code || 'failed_before_precharge');
    e.vault = e.vault || {
      callId, status: current?.status || 'failed', simulated, broadcast: false,
      needsReconciliation: current?.status === 'precharged',
    };
    throw e;
  }
}

// ---------------------------------------------------------------------------
// x402 test-mode settlement: proof -> nonce consume -> vault ledger path
// ---------------------------------------------------------------------------

// Called by the x402 handler only after structural validation passed, in
// test mode, with an allowlisted operator payer. Consumes the nonce in
// the durable store FIRST (replay can never settle twice), then settles
// through runVaultBillingTest with the simulator/mock chain. Signature
// verification remains unproven (USDG EIP-712 domain version unknown), so
// this is labelled test settlement of a structurally-valid proof, never
// a public payment.
export async function settleX402TestPayment({
  account, apiKey, payer, nonce, amountMicro, validBefore,
  env = process.env, chain = null, journal = null, nonceStore = null,
} = {}) {
  const cfg = x402TestConfig(env);
  if (!cfg.enabled) {
    const e = err(403, 'x402_test_disabled', `x402 test mode is disabled (${cfg.reasons.join(', ')})`);
    e.reasons = cfg.reasons;
    throw e;
  }
  if (lower(payer) !== OPERATOR_ADDRESS || !isAllowlisted(payer, env)) {
    throw err(403, 'operator_test_only', 'x402 test settlement only accepts the operator test wallet');
  }
  if (!nonceStore || typeof nonceStore.consume !== 'function') {
    throw err(500, 'journal_not_configured', 'A durable x402 nonce store is required');
  }
  const consumed = await nonceStore.consume({
    payer, nonce, amountMicro, expiresAt: validBefore || Math.floor(Date.now() / 1000) + 3600,
  });
  if (!consumed) throw err(409, 'nonce_replay', 'x402 nonce was already consumed');
  const out = await runVaultBillingTest({
    account, apiKey, wallet: payer, estimateMicro: amountMicro,
    execute: async () => ({ actualMicro: amountMicro, x402Test: true }),
    env, chain, journal,
    model: 'x402-test', prompt: `x402:${lower(nonce)}`,
    idempotencyKey: `x402-${lower(payer)}-${lower(nonce)}`,
    rateLimit: false,
  });
  return {
    settled: true, testMode: true, simulated: out.simulated, broadcast: false,
    signatureVerified: false, // structural only; domain version unproven
    callId: out.callId, chargedMicro: out.chargedMicro, nonce: lower(nonce),
  };
}

import {
  ADDRESS_RE, VAULT_ASSET, VAULT_CHAIN_ID, DEPLOYED_VAULT_ADDRESS,
  aggregateVaultLogs, fetchVaultSnapshot, serializeVaultSummary,
} from '../../../lib/vault-indexer.js';
import { configStatus } from '../../../lib/policy.js';
import { rateLimit } from '../../../lib/tools-common.js';

export const dynamic = 'force-dynamic';

// GET /api/vault[?address=0x…] — read-only deployed VeltaVault state/history.
// Operator test flow proven on-chain 2026-12-17 (deposit → preCharge →
// settle → record → withdraw). Public top-up remains closed pending
// external audit; no money is being accepted and Velta takes no fee.
// Billing/x402 flags derive from server config (env AND wiring, see
// lib/policy.js) and stay false; no signing/broadcast is wired here.
// Amounts atomic USDG (6 dec) strings.
//
// H1 hardening: this endpoint is unauthenticated, so it is per-IP rate
// limited, state+logs come from a 30s in-process cache over chunked,
// timeout- and byte-capped RPC reads, history is capped at the latest
// 100 events (totals still cover the full indexed history), and errors
// are generic — RPC/config detail never reaches the caller.
const NOTE = 'The Velta vault has been tested end to end on-chain by the operator (deposit, allowance, charge, settle, withdraw). '
  + 'Public top-up remains closed pending external audit; no money is being accepted and Velta takes no fee.';
const HISTORY_LIMIT = 100;
const RATE_LIMIT_PER_MINUTE = 60;

const emptySummary = (user) => serializeVaultSummary({
  user, balance: 0n, spent: 0n, reserved: 0n,
  totals: { deposited: 0n, withdrawn: 0n, preCharged: 0n, spent: 0n, settledRefunded: 0n, refunded: 0n, reclaimed: 0n, recordedCost: 0n },
  history: [],
});

export async function GET(req) {
  const config = configStatus(process.env);
  const base = {
    deployed: true,
    live: false,
    topUpOpen: false,
    depositsOpen: false,
    billingEnabled: config.billingEnabled,
    billingTestMode: config.billingTestMode === true,
    x402Enabled: config.x402Enabled,
    x402TestMode: config.x402TestMode === true,
    fee: 0,
    chainId: VAULT_CHAIN_ID,
    asset: VAULT_ASSET.symbol,
    decimals: VAULT_ASSET.decimals,
    vaultAddress: DEPLOYED_VAULT_ADDRESS,
    note: NOTE,
  };
  try {
    rateLimit(req, 'vault', RATE_LIMIT_PER_MINUTE, 60000);
  } catch (e) {
    return Response.json(
      { ...base, enabled: true, error: 'rate_limited', message: 'Too many requests; try again in a minute.' },
      { status: 429, headers: e?.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {} },
    );
  }
  const address = new URL(req.url).searchParams.get('address');
  if (address !== null && !ADDRESS_RE.test(address)) {
    return Response.json(
      { error: 'invalid_address', message: 'address must be a 0x-prefixed 20-byte hex address' },
      { status: 400 },
    );
  }
  try {
    const { state, logs } = await fetchVaultSnapshot();
    const user = address ? address.toLowerCase() : null;
    const summary = user
      ? serializeVaultSummary(aggregateVaultLogs(logs, { address: user }))
      : emptySummary(null);
    const historyTotal = summary.history.length;
    return Response.json({
      ...base, enabled: true, state,
      eventCount: logs.length,
      ...summary,
      history: summary.history.slice(-HISTORY_LIMIT),
      historyTotal,
      historyTruncated: historyTotal > HISTORY_LIMIT,
    }, { headers: { 'cache-control': 'public, max-age=30' } });
  } catch {
    return Response.json(
      {
        ...base, enabled: true, error: 'vault_rpc_error',
        message: 'Vault data is temporarily unavailable.',
        ...emptySummary(address?.toLowerCase() ?? null),
        historyTotal: 0, historyTruncated: false,
      },
      { status: 502 },
    );
  }
}

// USDG deposit detection — READ-ONLY LOGIC ONLY, HARD DISABLED, not wired to
// any route, cron, RPC poller or ledger. There is no deposit address: the
// expected recipient is a required argument precisely so this file can never
// publish or imply one. Nothing here fetches anything; a future watcher would
// feed it eth_getLogs results plus the canonical block hashes, and only an
// operator-approved activation (see PAYMENTS.md) may connect its output to
// lib/payments.js creditConfirmedDeposit.
//
// Token facts re-verified read-only on 2026-12-17 against the public
// Robinhood Chain RPC already used in lib/tools-chain.js: eth_chainId
// 0x1237 = 4663, symbol() = "USDG", name() = "Global Dollar",
// decimals() = 6. That proves what the contract reports, not who issued it.
export const DEPOSITS_ENABLED = false;
export const USDG = Object.freeze({
  chainId: 4663,
  address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
  symbol: 'USDG',
  name: 'Global Dollar',
  decimals: 6, // 1 atomic unit = 1 micro-USD in the ledger
});

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

function err(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : '');
function blockNumber(v) {
  if (Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^0x[0-9a-fA-F]+$/.test(v)) { const n = Number(BigInt(v)); return Number.isSafeInteger(n) ? n : null; }
  return null;
}
const topicAddress = (t) => (/^0x0{24}[0-9a-fA-F]{40}$/.test(t || '') ? `0x${t.slice(26).toLowerCase()}` : null);

// Judge one ERC-20 log. Fail-closed at every step: anything malformed,
// foreign, unconfirmed, or without a matching canonical block hash is never
// creditable. Returns {status: 'ignored'|'pending'|'reorged'|'creditable'}.
export function evaluateDepositLog(log, {
  chainId = USDG.chainId, expectedTo, headBlock, minConfirmations = 20,
  canonicalBlockHash = null, minAmountMicro = 1, token = USDG.address,
} = {}) {
  if (!ADDRESS.test(expectedTo || '')) throw err(500, 'not_configured', 'expectedTo must be an explicit address; there is no default deposit address');
  if (!Number.isSafeInteger(minConfirmations) || minConfirmations < 1) throw err(400, 'invalid', 'minConfirmations must be >= 1');
  const ignore = (reason) => ({ status: 'ignored', reason });
  if (!log || typeof log !== 'object') return ignore('malformed_log');
  if (chainId !== USDG.chainId) return ignore('wrong_chain');
  if (log.removed === true) return { status: 'reorged', reason: 'log_removed' };
  if (lower(log.address) !== lower(token)) return ignore('wrong_token');
  if (!Array.isArray(log.topics) || log.topics.length !== 3 || lower(log.topics[0]) !== TRANSFER_TOPIC) return ignore('not_transfer');
  const from = topicAddress(log.topics[1]); const to = topicAddress(log.topics[2]);
  if (!from || !to) return ignore('malformed_topics');
  if (to !== lower(expectedTo)) return ignore('not_ours');
  if (!HASH.test(log.transactionHash || '') || !HASH.test(log.blockHash || '')) return ignore('malformed_hash');
  const block = blockNumber(log.blockNumber);
  const head = blockNumber(headBlock);
  const logIndex = blockNumber(log.logIndex);
  if (block === null || head === null || logIndex === null) return ignore('malformed_numbers');
  if (typeof log.data !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(log.data)) return ignore('malformed_amount');
  const atomic = BigInt(log.data);
  if (atomic <= 0n) return ignore('zero_amount');
  if (atomic > BigInt(Number.MAX_SAFE_INTEGER)) return ignore('amount_out_of_range');
  const amountMicro = Number(atomic); // 6 decimals: atomic == micro
  if (amountMicro < minAmountMicro) return ignore('below_minimum');

  const event = {
    chainId, token: lower(token), from, to, amountMicro,
    txHash: lower(log.transactionHash), logIndex, blockNumber: block,
    blockHash: lower(log.blockHash),
    sourceRef: `${chainId}:${lower(log.transactionHash)}:${logIndex}`,
    confirmations: head - block + 1,
  };
  if (block > head) return { status: 'pending', reason: 'block_ahead_of_head', event };
  // Reorg guard: the block hash we saw the log in must still be the canonical
  // hash at that height. Unknown canonical hash = not creditable yet.
  if (!canonicalBlockHash) return { status: 'pending', reason: 'canonical_hash_unknown', event };
  if (lower(canonicalBlockHash) !== event.blockHash) return { status: 'reorged', reason: 'block_hash_changed', event };
  if (event.confirmations < minConfirmations) return { status: 'pending', reason: 'awaiting_confirmations', event };
  return { status: 'creditable', event };
}

// Stateful watcher logic over batches of logs (still no fetching). Dedupe is
// by chain:txHash:logIndex. If an already-credited event later shows up in a
// different block, with a different amount, or removed, the watcher FREEZES:
// it credits nothing further and raises an alert, because silently debiting a
// user or continuing after a deep reorg are both wrong. A human unfreezes.
export function createDepositWatcher({
  enabled = DEPOSITS_ENABLED, expectedTo, minConfirmations = 20, minAmountMicro = 1,
} = {}) {
  if (enabled && !ADDRESS.test(expectedTo || '')) throw err(500, 'not_configured', 'expectedTo is required');
  const credited = new Map(); // sourceRef -> event
  let frozen = false;
  const alerts = [];

  return {
    enabled,
    get frozen() { return frozen; },
    alerts: () => alerts.map((a) => ({ ...a })),
    creditedCount: () => credited.size,

    observe(logs, { headBlock, canonicalHashes = {}, chainId = USDG.chainId } = {}) {
      if (!enabled) throw err(403, 'deposits_disabled', 'Velta deposit detection is disabled');
      if (!Array.isArray(logs)) throw err(400, 'invalid', 'logs must be an array');
      const out = { creditable: [], pending: [], ignored: 0, reorged: [] };
      for (const log of logs) {
        const block = blockNumber(log?.blockNumber);
        const r = evaluateDepositLog(log, {
          chainId, expectedTo, headBlock, minConfirmations, minAmountMicro,
          canonicalBlockHash: block === null ? null : canonicalHashes[block] ?? canonicalHashes[String(block)] ?? null,
        });
        if (r.status === 'ignored') { out.ignored++; continue; }

        // A removed log carries no parsed event; match it by tx + logIndex.
        const ref = r.event?.sourceRef
          || (HASH.test(log.transactionHash || '') && blockNumber(log.logIndex) !== null
            ? `${chainId}:${lower(log.transactionHash)}:${blockNumber(log.logIndex)}` : null);
        const prior = ref ? credited.get(ref) : null;

        if (prior) {
          const changed = r.status === 'reorged'
            || (r.event && (r.event.blockHash !== prior.blockHash || r.event.amountMicro !== prior.amountMicro || r.event.from !== prior.from));
          if (changed) {
            frozen = true;
            alerts.push({ kind: 'credited_deposit_reorged', sourceRef: ref, reason: r.reason || 'event_changed' });
            out.reorged.push({ sourceRef: ref, reason: r.reason || 'event_changed' });
          }
          continue; // already credited: never credit twice
        }
        if (r.status === 'reorged') { out.reorged.push({ sourceRef: ref, reason: r.reason }); continue; }
        if (r.status === 'pending') { out.pending.push(r); continue; }
        if (frozen) { out.pending.push({ status: 'pending', reason: 'watcher_frozen', event: r.event }); continue; }
        credited.set(r.event.sourceRef, r.event);
        out.creditable.push(r.event);
      }
      return out;
    },

    // Human decision after investigating an alert; requires a reference to
    // whatever the operator checked. Never called automatically.
    unfreezeByOperator({ operatorRef } = {}) {
      if (!enabled) throw err(403, 'deposits_disabled', 'Velta deposit detection is disabled');
      if (typeof operatorRef !== 'string' || operatorRef.length < 8) throw err(400, 'invalid', 'operatorRef is required');
      frozen = false;
      alerts.push({ kind: 'unfrozen_by_operator', operatorRef });
      return { frozen };
    },
  };
}

export const depositWatcher = createDepositWatcher();

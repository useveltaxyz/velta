// VeltaVault event indexer — READ-ONLY.
//
// Operator test flow proven on-chain 2026-12-17 (deposit -> preCharge ->
// settle -> record -> withdraw). Public top-up remains closed pending
// external audit; no money is being accepted and Velta takes no fee.
// This module only reads contract state and decodes
// VeltaVault event logs (USDG, 6 decimals, Robinhood Chain 4663).
//
// No keys, no signing, no writes: fetchLogs is a plain JSON-RPC eth_getLogs
// read, and everything else is a pure function over raw logs of the shape
// { topics, data, blockNumber, txHash|transactionHash, logIndex, removed? }
// (hex strings as eth_getLogs returns them, or plain numbers for
// blockNumber/logIndex in tests).
//
// Balance semantics, mirroring the contract's event flow:
//   Deposit      balance += amount
//   Withdraw     balance -= amount   (withdrawWithSig emits BOTH Withdraw
//                                     and WithdrawWithSig; only Withdraw is
//                                     counted, WithdrawWithSig is history)
//   PreCharged   balance -= amount   (held/reserved for an in-flight call)
//   Settled      balance += refunded (cost was already taken at pre-charge;
//                                     spent += cost)
//   Refunded     balance += amount   (whole pre-charge returned, call failed)
//   CallRecorded no balance change   (audit record; its cost is the settled
//                                     cost, counted once via Settled)
//   HoldReclaimed balance += amount  (v2: expired 1h hold returned to user)
//   AllowanceSet / AllowanceRevoked / NonceCancelled / OperatorRevoked /
//   DailyCapPerUserSet
//                    no balance change (v2 control history only)
// reserved = preCharged - settled(cost + refunded) - refunded - reclaimed,
// i.e. what is
// still held for calls that have not settled or been refunded. Amounts are
// BigInt atomic USDG units (6 decimals) throughout; nothing is clamped, so a
// partial log window can honestly produce a negative balance.

import { keccak256Hex } from './tools-keccak.js';

export const VAULT_CHAIN_ID = 4663;
export const DEPLOYED_VAULT_ADDRESS = '0x824beb7d1b6690ea1b8362b085d29c0b66d59248';
export const DEPLOYED_VAULT_FROM_BLOCK = 140388940;
export const VAULT_OWNER = '0xf128e7c11ac38a718b5f404803ae0f937824bc4d';
export const VAULT_OPERATOR = '0xe781ce8577fccE85092C8F324FC071E0d169Fcb6'.toLowerCase();
export const VAULT_UNDERLYING = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const VAULT_ASSET = Object.freeze({ symbol: 'USDG', decimals: 6, chainId: VAULT_CHAIN_ID });
// Same public Robinhood Chain RPC lib/tools-chain.js already uses. Only ever
// read from; overridable via VELTA_VAULT_RPC_URL for an operator's own node.
export const DEFAULT_VAULT_RPC_URL = 'https://rpc.mainnet.chain.robinhood.com';

export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;

// Canonical event signatures (indexed markers stripped — topic0 is the
// keccak256 of exactly this string). topic0 is computed with the existing
// verified lib/tools-keccak.js, not hard-coded, so a signature typo cannot
// silently point the indexer at the wrong events.
export const VAULT_EVENTS_V1 = Object.freeze({
  Deposit: 'Deposit(address,uint256)',
  Withdraw: 'Withdraw(address,uint256)',
  WithdrawWithSig: 'WithdrawWithSig(address,address,uint256,uint256)',
  PreCharged: 'PreCharged(bytes32,address,bytes32,uint256)',
  Settled: 'Settled(bytes32,address,uint256,uint256,uint256)',
  Refunded: 'Refunded(bytes32,address,uint256)',
  CallRecorded: 'CallRecorded(bytes32,address,bytes32,bytes32,uint256,uint256)',
});
// Vault v2 (contracts/src/VeltaVaultV2.sol as landed 2026-12-17, NOT
// deployed/pinned): signatures below match that file exactly. Both
// PreCharged shapes decode — v1 (amount) and v2 (amount, expiresAt).
export const VAULT_EVENTS_V2 = Object.freeze({
  PreChargedWithExpiry: 'PreCharged(bytes32,address,bytes32,uint256,uint256)',
  AllowanceSet: 'AllowanceSet(address,uint256,uint256)',
  AllowanceRevoked: 'AllowanceRevoked(address,uint256,uint256)',
  HoldReclaimed: 'HoldReclaimed(bytes32,address,address,uint256)',
  NonceCancelled: 'NonceCancelled(address,uint256,uint256)',
  OperatorRevoked: 'OperatorRevoked(address)',
  DailyCapPerUserSet: 'DailyCapPerUserSet(uint256,uint256)',
});
export const VAULT_EVENTS = Object.freeze({ ...VAULT_EVENTS_V1, ...VAULT_EVENTS_V2 });

const topic0Of = (sigs) => Object.freeze(Object.fromEntries(
  Object.entries(sigs).map(([name, sig]) => [name, keccak256Hex(Buffer.from(sig, 'utf8'))]),
));
export const VAULT_TOPIC0_V1 = topic0Of(VAULT_EVENTS_V1);
export const VAULT_TOPIC0_V2 = topic0Of(VAULT_EVENTS_V2);
export const VAULT_TOPIC0 = topic0Of(VAULT_EVENTS);
// topic0 -> decode variant. The variant (not just the event name)
// determines the exact topic/word layout; anything else fails closed.
const VARIANT_BY_TOPIC0 = new Map([
  ...Object.entries(VAULT_TOPIC0).map(([name, t]) => [t, name]),
]);

const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : '');

// Topic holding an indexed address: 12 zero bytes + the 20-byte address.
function topicAddress(topic) {
  return /^0x0{24}[0-9a-fA-F]{40}$/.test(topic || '') ? `0x${topic.slice(26).toLowerCase()}` : null;
}
const topicBytes32 = (topic) => (HASH_RE.test(topic || '') ? topic.toLowerCase() : null);

// Split `data` into 32-byte words; null unless it is exactly `count` words.
function dataWords(data, count) {
  if (typeof data !== 'string' || !/^0x([0-9a-fA-F]{64})*$/.test(data)) return null;
  const hex = data.slice(2);
  if (hex.length !== count * 64) return null;
  return Array.from({ length: count }, (_, i) => `0x${hex.slice(i * 64, (i + 1) * 64).toLowerCase()}`);
}

function toCount(v) {
  if (Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^0x[0-9a-fA-F]+$/.test(v)) {
    const n = Number(BigInt(v));
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/**
 * Decode one raw log into a vault event, or null when it is not a
 * well-formed VeltaVault event (unknown topic0, wrong topic/word count,
 * malformed fields, or a reorged-away `removed: true` log). Fail-closed:
 * anything ambiguous is ignored by the aggregator, never guessed at.
 * Amounts come back as BigInt atomic USDG units.
 */
export function decodeVaultLog(log, { vaultAddress = DEPLOYED_VAULT_ADDRESS } = {}) {
  if (!log || typeof log !== 'object' || log.removed === true) return null;
  // M1: only logs emitted by the pinned deployed vault count by default.
  // A look-alike contract emitting identical topics must never enter the
  // totals. A future v2 read must pass its (separately reviewed/pinned)
  // address explicitly — there is no env auto-switch away from v1.
  if (!ADDRESS_RE.test(vaultAddress || '') || lower(log.address) !== lower(vaultAddress)) return null;
  if (!Array.isArray(log.topics) || log.topics.length === 0) return null;
  const variant = VARIANT_BY_TOPIC0.get(lower(log.topics[0]));
  if (!variant) return null;
  const type = variant === 'PreChargedWithExpiry' ? 'PreCharged' : variant;
  const txHash = lower(log.txHash || log.transactionHash);
  const blockNumber = toCount(log.blockNumber);
  const logIndex = toCount(log.logIndex);
  if (!HASH_RE.test(txHash) || blockNumber === null || logIndex === null) return null;
  const base = { type, txHash, blockNumber, logIndex };

  switch (variant) {
    case 'Deposit': {
      const user = topicAddress(log.topics[1]);
      const words = dataWords(log.data, 1);
      if (log.topics.length !== 2 || !user || !words) return null;
      return { ...base, user, amount: BigInt(words[0]) };
    }
    case 'Withdraw': {
      const user = topicAddress(log.topics[1]);
      const words = dataWords(log.data, 1);
      if (log.topics.length !== 2 || !user || !words) return null;
      return { ...base, user, amount: BigInt(words[0]) };
    }
    case 'WithdrawWithSig': {
      const user = topicAddress(log.topics[1]);
      const to = topicAddress(log.topics[2]);
      const words = dataWords(log.data, 2); // amount, nonce
      if (log.topics.length !== 3 || !user || !to || !words) return null;
      return { ...base, user, to, amount: BigInt(words[0]), nonce: BigInt(words[1]) };
    }
    case 'PreCharged': { // v1 shape: data = amount
      const callId = topicBytes32(log.topics[1]);
      const user = topicAddress(log.topics[2]);
      const keyId = topicBytes32(log.topics[3]);
      const words = dataWords(log.data, 1); // amount; keyId is indexed
      if (log.topics.length !== 4 || !callId || !user || !keyId || !words) return null;
      return { ...base, callId, user, keyId, amount: BigInt(words[0]), expiresAt: null, expiry: null, vaultVersion: 1 };
    }
    case 'PreChargedWithExpiry': { // v2 shape: data = amount, expiresAt (unix seconds)
      const callId = topicBytes32(log.topics[1]);
      const user = topicAddress(log.topics[2]);
      const keyId = topicBytes32(log.topics[3]);
      const words = dataWords(log.data, 2);
      if (log.topics.length !== 4 || !callId || !user || !keyId || !words) return null;
      return { ...base, callId, user, keyId, amount: BigInt(words[0]), expiresAt: BigInt(words[1]), expiry: BigInt(words[1]), vaultVersion: 2 };
    }
    case 'AllowanceSet': { // user indexed; data = amount, expiry
      const user = topicAddress(log.topics[1]);
      const words = dataWords(log.data, 2);
      if (log.topics.length !== 2 || !user || !words) return null;
      return { ...base, user, amount: BigInt(words[0]), expiry: BigInt(words[1]), vaultVersion: 2 };
    }
    case 'AllowanceRevoked': { // data = previousAmount, previousExpiry
      const user = topicAddress(log.topics[1]);
      const words = dataWords(log.data, 2);
      if (log.topics.length !== 2 || !user || !words) return null;
      return {
        ...base, user, previousAmount: BigInt(words[0]),
        previousExpiry: BigInt(words[1]), amount: BigInt(words[0]), vaultVersion: 2,
      };
    }
    case 'HoldReclaimed': { // callId, user, reclaimer indexed; data = amount
      const callId = topicBytes32(log.topics[1]);
      const user = topicAddress(log.topics[2]);
      const reclaimer = topicAddress(log.topics[3]);
      const words = dataWords(log.data, 1);
      if (log.topics.length !== 4 || !callId || !user || !reclaimer || !words) return null;
      return { ...base, callId, user, reclaimer, amount: BigInt(words[0]), vaultVersion: 2 };
    }
    case 'NonceCancelled': { // data = oldNonce, newNonce
      const user = topicAddress(log.topics[1]);
      const words = dataWords(log.data, 2);
      if (log.topics.length !== 2 || !user || !words) return null;
      return {
        ...base, user, oldNonce: BigInt(words[0]), newNonce: BigInt(words[1]),
        nonce: BigInt(words[1]), vaultVersion: 2,
      };
    }
    case 'OperatorRevoked': { // oldOperator indexed; owner action, no user
      const oldOperator = topicAddress(log.topics[1]);
      const words = dataWords(log.data, 0);
      if (log.topics.length !== 2 || !oldOperator || !words) return null;
      return { ...base, user: oldOperator, oldOperator, vaultVersion: 2 };
    }
    case 'DailyCapPerUserSet': { // data = oldCap, newCap; no indexed fields
      const words = dataWords(log.data, 2);
      if (log.topics.length !== 1 || !words) return null;
      return {
        ...base, user: null, oldCap: BigInt(words[0]), newCap: BigInt(words[1]),
        amount: BigInt(words[1]), vaultVersion: 2,
      };
    }
    case 'Settled': {
      const callId = topicBytes32(log.topics[1]);
      const user = topicAddress(log.topics[2]);
      const words = dataWords(log.data, 3); // heldAmount, actualCost, refunded
      if (log.topics.length !== 3 || !callId || !user || !words) return null;
      return { ...base, callId, user, held: BigInt(words[0]), cost: BigInt(words[1]), refunded: BigInt(words[2]) };
    }
    case 'Refunded': {
      const callId = topicBytes32(log.topics[1]);
      const user = topicAddress(log.topics[2]);
      const words = dataWords(log.data, 1);
      if (log.topics.length !== 3 || !callId || !user || !words) return null;
      return { ...base, callId, user, amount: BigInt(words[0]) };
    }
    case 'CallRecorded': {
      const callId = topicBytes32(log.topics[1]);
      const user = topicAddress(log.topics[2]);
      const words = dataWords(log.data, 4); // modelHash, promptHash, cost, timestamp
      if (log.topics.length !== 3 || !callId || !user || !words) return null;
      return { ...base, callId, user, modelHash: words[0], promptHash: words[1], cost: BigInt(words[2]), timestamp: BigInt(words[3]) };
    }
    default:
      return null;
  }
}

const emptyTotals = () => ({
  deposited: 0n, withdrawn: 0n, preCharged: 0n,
  spent: 0n, settledRefunded: 0n, refunded: 0n, reclaimed: 0n, recordedCost: 0n,
});

function applyEvent(totals, e) {
  switch (e.type) {
    case 'Deposit': totals.deposited += e.amount; break;
    case 'Withdraw': totals.withdrawn += e.amount; break;
    // WithdrawWithSig: the contract emits Withdraw alongside it for the
    // same movement, so counting both would double-subtract (H2). History
    // only; the Withdraw event carries the amount.
    case 'WithdrawWithSig': break;
    case 'PreCharged': totals.preCharged += e.amount; break;
    case 'Settled': totals.spent += e.cost; totals.settledRefunded += e.refunded; break;
    case 'Refunded': totals.refunded += e.amount; break;
    case 'HoldReclaimed': totals.reclaimed += e.amount; break;
    // AllowanceSet / NonceCancelled / OperatorRevoked: user-control
    // history only, no balance movement.
    case 'AllowanceSet':
    case 'AllowanceRevoked':
    case 'NonceCancelled':
    case 'OperatorRevoked':
    case 'DailyCapPerUserSet': break;
    case 'CallRecorded': totals.recordedCost += e.cost; break;
    default: break;
  }
}

const balanceOf = (t) => t.deposited - t.withdrawn - t.preCharged + t.settledRefunded + t.refunded + (t.reclaimed || 0n);
const reservedOf = (t) => t.preCharged - t.spent - t.settledRefunded - t.refunded - (t.reclaimed || 0n);

function summarize(user, totals, history) {
  return {
    user,
    balance: balanceOf(totals),
    spent: totals.spent,
    reserved: reservedOf(totals),
    totals: { ...totals },
    history,
  };
}

/**
 * Decode, dedupe (by txHash + logIndex, first copy wins) and sort raw logs
 * by (blockNumber, logIndex), then aggregate per user. With `address`, only
 * that user's summary is returned (zeroed when they have no events);
 * without it, a Map of every user seen. `ignored` counts logs that were
 * duplicates or not well-formed vault events.
 */
export function aggregateVaultLogs(logs, { address, vaultAddress } = {}) {
  const wanted = address ? address.toLowerCase() : null;
  if (wanted && !ADDRESS_RE.test(wanted)) throw new Error('address must be a 0x-prefixed 20-byte hex address');
  const seen = new Set();
  const events = [];
  let ignored = 0;
  for (const log of Array.isArray(logs) ? logs : []) {
    const e = decodeVaultLog(log, vaultAddress ? { vaultAddress } : {});
    if (!e) { ignored++; continue; }
    const key = `${e.txHash}:${e.logIndex}`;
    if (seen.has(key)) { ignored++; continue; }
    seen.add(key);
    events.push(e);
  }
  events.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);

  const byUser = new Map();
  for (const e of events) {
    if (!e.user) continue; // e.g. DailyCapPerUserSet: counted in eventCount, no user bucket
    if (wanted && e.user !== wanted) continue;
    if (!byUser.has(e.user)) byUser.set(e.user, { totals: emptyTotals(), history: [] });
    const entry = byUser.get(e.user);
    applyEvent(entry.totals, e);
    entry.history.push(e);
  }
  if (wanted) {
    const entry = byUser.get(wanted) || { totals: emptyTotals(), history: [] };
    return { ...summarize(wanted, entry.totals, entry.history), ignored, eventCount: entry.history.length };
  }
  const users = new Map([...byUser].map(([user, e]) => [user, summarize(user, e.totals, e.history)]));
  return { users, ignored, eventCount: events.length };
}

/** JSON-safe form of a summary: every BigInt becomes a decimal string. */
export function serializeVaultSummary(summary) {
  const str = (v) => (typeof v === 'bigint' ? v.toString() : v);
  return {
    user: summary.user,
    balance: str(summary.balance),
    spent: str(summary.spent),
    reserved: str(summary.reserved),
    totals: Object.fromEntries(Object.entries(summary.totals).map(([k, v]) => [k, str(v)])),
    history: summary.history.map((e) => Object.fromEntries(
      Object.entries(e).map(([k, v]) => [k, str(v)]),
    )),
  };
}

/**
 * The pinned deployed vault address. M2: the address is NOT operator-
 * configurable — an env value that is set but is not exactly the deployed
 * vault (invalid, zero, or a different contract) fails closed by throwing,
 * never by silently falling back to a read target the operator did not
 * intend. Unset/empty means the pinned deployed vault.
 */
export function vaultAddressFromEnv(env = process.env) {
  const raw = typeof env?.VELTA_VAULT_ADDRESS === 'string' ? env.VELTA_VAULT_ADDRESS.trim() : '';
  if (!raw) return DEPLOYED_VAULT_ADDRESS;
  if (raw.toLowerCase() === DEPLOYED_VAULT_ADDRESS) return DEPLOYED_VAULT_ADDRESS;
  throw new Error('vault address configuration is invalid');
}

/**
 * The RPC endpoint. M2: https only, except http to a loopback host for a
 * local node; URLs carrying credentials are refused. Anything else fails
 * closed. The URL itself is never echoed in an error.
 */
export function vaultRpcUrlFromEnv(env = process.env) {
  const raw = typeof env?.VELTA_VAULT_RPC_URL === 'string' ? env.VELTA_VAULT_RPC_URL.trim() : '';
  if (!raw) return DEFAULT_VAULT_RPC_URL;
  let url;
  try { url = new URL(raw); } catch { throw new Error('vault RPC configuration is invalid'); }
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (url.username || url.password
    || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) {
    throw new Error('vault RPC configuration is invalid');
  }
  return raw;
}

export const VAULT_RPC_TIMEOUT_MS = 8000;
export const VAULT_RPC_MAX_BYTES = 2 * 1024 * 1024;
export const VAULT_LOG_CHUNK_BLOCKS = 100000;
export const VAULT_MAX_LOGS = 10000;
export const VAULT_MAX_CHUNKS = 200;

// One JSON-RPC POST with a hard timeout and a hard response byte cap.
// Every failure is a generic error: RPC error text and URLs (which may
// carry operator credentials) never reach callers or the public API.
async function rpcRequest(fetchImpl, rpcUrl, payload, { timeoutMs = VAULT_RPC_TIMEOUT_MS, maxBytes = VAULT_RPC_MAX_BYTES } = {}) {
  let res;
  try {
    res = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { throw new Error('vault RPC request failed'); }
  if (!res || !res.ok) throw new Error('vault RPC request failed');
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('vault RPC response too large');
  let text = null;
  try {
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* already closed */ }
          throw new Error('vault RPC response too large');
        }
        chunks.push(Buffer.from(value));
      }
      text = Buffer.concat(chunks).toString('utf8');
    } else if (typeof res.text === 'function') {
      text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('vault RPC response too large');
    } else if (typeof res.json === 'function') {
      // Test doubles only; a real fetch Response always has a body stream,
      // so the byte cap above is what runs in production.
      return await res.json();
    }
  } catch (e) {
    if (e?.message === 'vault RPC response too large') throw e;
    throw new Error('vault RPC request failed');
  }
  try { return JSON.parse(text); } catch { throw new Error('vault RPC request failed'); }
}

// Block spec -> number, or null for 'latest'/'pending' (resolved via
// eth_blockNumber). Invalid specs fail closed with a generic error.
function parseBlockNumber(v, fallback) {
  if (v === undefined || v === null || v === '') v = fallback;
  if (Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === 'earliest') return 0;
    if (t === 'latest' || t === 'pending') return null;
    if (/^\d+$/.test(t) || /^0x[0-9a-fA-F]+$/.test(t)) {
      const n = Number(BigInt(t));
      if (Number.isSafeInteger(n)) return n;
    }
  }
  throw new Error('vault block configuration is invalid');
}

const hexBlock = (n) => `0x${n.toString(16)}`;

/**
 * Fetch raw VeltaVault logs via JSON-RPC eth_getLogs, chunked into
 * bounded block ranges (public RPCs cap ranges, and one unbounded
 * full-history request is a self-DoS as the chain grows). Fails closed —
 * generic error, never partial history — when the range needs more than
 * maxChunks chunks or returns more than maxLogs logs.
 */
export async function fetchVaultLogs({
  env = process.env,
  fetchImpl = globalThis.fetch,
  fromBlock,
  toBlock = 'latest',
  chunkBlocks = VAULT_LOG_CHUNK_BLOCKS,
  maxLogs = VAULT_MAX_LOGS,
  maxChunks = VAULT_MAX_CHUNKS,
  timeoutMs,
  maxBytes,
} = {}) {
  const address = vaultAddressFromEnv(env);
  const rpcUrl = vaultRpcUrlFromEnv(env);
  if (!Number.isSafeInteger(chunkBlocks) || chunkBlocks < 1
    || !Number.isSafeInteger(maxLogs) || maxLogs < 1
    || !Number.isSafeInteger(maxChunks) || maxChunks < 1) {
    throw new Error('vault indexer configuration is invalid');
  }
  let from = parseBlockNumber(fromBlock ?? env?.VELTA_VAULT_FROM_BLOCK, DEPLOYED_VAULT_FROM_BLOCK);
  let to = parseBlockNumber(toBlock, 'latest');
  if (from === null || to === null) {
    const json = await rpcRequest(fetchImpl, rpcUrl,
      { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }, { timeoutMs, maxBytes });
    if (!json || json.error || typeof json.result !== 'string' || !/^0x[0-9a-fA-F]+$/.test(json.result)) {
      throw new Error('vault RPC request failed');
    }
    const latest = Number(BigInt(json.result));
    if (!Number.isSafeInteger(latest)) throw new Error('vault RPC request failed');
    if (from === null) from = latest;
    if (to === null) to = latest;
  }
  if (from > to) return { enabled: true, address, logs: [], fromBlock: from, toBlock: to, chunkCount: 0 };
  const chunkCount = Math.ceil((to - from + 1) / chunkBlocks);
  if (chunkCount > maxChunks) throw new Error('vault history exceeds indexer limits');
  const logs = [];
  for (let start = from; start <= to; start += chunkBlocks) {
    const end = Math.min(start + chunkBlocks - 1, to);
    const filter = {
      address,
      topics: [Object.values(VAULT_TOPIC0)],
      fromBlock: hexBlock(start),
      toBlock: hexBlock(end),
    };
    const json = await rpcRequest(fetchImpl, rpcUrl,
      { jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [filter] }, { timeoutMs, maxBytes });
    if (!json || json.error || !Array.isArray(json.result)) throw new Error('vault RPC request failed');
    logs.push(...json.result);
    if (logs.length > maxLogs) throw new Error('vault history exceeds indexer limits');
  }
  return { enabled: true, address, logs, fromBlock: from, toBlock: to, chunkCount };
}

const STATE_CALLS = [
  ['owner', 'owner()', 'address'],
  ['operator', 'operator()', 'address'],
  ['underlying', 'underlying()', 'address'],
  ['totalBalances', 'totalBalances()', 'uint'],
  ['totalHeld', 'totalHeld()', 'uint'],
  ['operatorBalance', 'operatorBalance()', 'uint'],
  ['reserves', 'reserves()', 'uint'],
  ['dailyCapPerKey', 'dailyCapPerKey()', 'uint'],
  ['killSwitch', 'killSwitch()', 'bool'],
  // Appended last (v2): dailyCapPerUser() reverts on the pinned v1
  // vault, so this one call is allowed to fail and the cap falls back
  // to dailyCapPerKey. On v2 the reverse holds. Either way the state
  // always carries BOTH fields plus dailyCapScope saying which getter
  // actually answered, so the dashboard never mislabels a per-key cap
  // as per-user (or vice versa). A valid zero is an answer, not a miss.
  ['dailyCapPerUser', 'dailyCapPerUser()', 'uint'],
];
const CAP_KEYS = new Set(['dailyCapPerKey', 'dailyCapPerUser']);
const selector = (sig) => keccak256Hex(Buffer.from(sig, 'utf8')).slice(0, 10);

/** Read live vault state via eth_call batch. Read-only, no signing. */
export async function fetchVaultState({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs, maxBytes } = {}) {
  const address = vaultAddressFromEnv(env);
  const rpcUrl = vaultRpcUrlFromEnv(env);
  const body = STATE_CALLS.map(([, sig], i) => ({
    jsonrpc: '2.0', id: i + 1, method: 'eth_call',
    params: [{ to: address, data: selector(sig) }, 'latest'],
  }));
  const json = await rpcRequest(fetchImpl, rpcUrl, body, { timeoutMs, maxBytes });
  if (!Array.isArray(json)) throw new Error('vault RPC request failed');
  const byId = new Map(json.map((r) => [r.id, r]));
  const state = {};
  STATE_CALLS.forEach(([key, , kind], i) => {
    const r = byId.get(i + 1);
    if (!r || r.error || typeof r.result !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(r.result)) {
      if (CAP_KEYS.has(key)) return; // resolved by the fallback below
      throw new Error('vault RPC request failed');
    }
    const word = r.result.slice(2).toLowerCase();
    state[key] = kind === 'address' ? `0x${word.slice(24)}`
      : kind === 'bool' ? BigInt(`0x${word}`) !== 0n
      : BigInt(`0x${word}`).toString();
  });
  // Cap fallback: at least one getter must have answered, else the read
  // is not trustworthy and fails closed like every other state field.
  if (state.dailyCapPerUser === undefined && state.dailyCapPerKey === undefined) {
    throw new Error('vault RPC request failed');
  }
  state.dailyCapScope = state.dailyCapPerUser !== undefined ? 'user' : 'key';
  state.dailyCapPerUser = state.dailyCapPerUser ?? state.dailyCapPerKey;
  state.dailyCapPerKey = state.dailyCapPerKey ?? state.dailyCapPerUser;
  return { address, state };
}

// 30s in-process cache for state+logs (H1): the public read endpoint must
// not turn every hit into a full-history RPC scan. Concurrent callers
// share one in-flight fetch; failures are never cached. Per-instance on
// serverless, like the rate limiter — a floor, not a distributed cache.
export const VAULT_CACHE_TTL_MS = 30000;
let snapshotCache = null; // { expiresAt, promise }

export function clearVaultSnapshotCache() { snapshotCache = null; }

export function fetchVaultSnapshot({ env = process.env, fetchImpl = globalThis.fetch, now = () => Date.now(), ttlMs = VAULT_CACHE_TTL_MS } = {}) {
  const t = now();
  if (snapshotCache && snapshotCache.expiresAt > t) return snapshotCache.promise;
  const promise = (async () => {
    const [{ state }, fetched] = await Promise.all([
      fetchVaultState({ env, fetchImpl }),
      fetchVaultLogs({ env, fetchImpl }),
    ]);
    return { state, address: fetched.address, logs: fetched.logs };
  })();
  snapshotCache = { expiresAt: t + ttlMs, promise };
  promise.catch(() => { if (snapshotCache?.promise === promise) snapshotCache = null; });
  return promise;
}

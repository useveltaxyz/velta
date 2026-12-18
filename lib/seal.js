// Receipt seals on Robinhood Chain.
//
// Once an hour (at most), every receipt not yet sealed and created before
// the current UTC hour is hashed into a Merkle tree, and the root is
// written on-chain in one zero-value transaction from the operator seal
// wallet to itself. The calldata is
//   "VELTA-SEAL-1" (12 bytes) || root (32) || receipt count (uint32) || hour end (uint64 unix)
// Only the root goes on-chain: no user, key, agent, prompt or answer. Any
// owner can fetch the Merkle proof for one of their receipts from
// /api/seals?receipt=<id> and check it against the transaction.
//
// Off unless the operator sets VELTA_SEAL_PRIVATE_KEY (a dedicated wallet
// holding a little ETH on Robinhood Chain for gas). Nothing here can move
// anything but that wallet's own gas.
import { db, rid } from './core.js';
import { CHAINS } from './tools-chain.js';
import { keccak256 } from './tools-keccak.js';
import { addressOf, privateKeyFrom, signEip1559 } from './evm-signer.js';

export const SEAL_CHAIN = CHAINS.robinhood;
export const SEAL_TAG = Buffer.from('VELTA-SEAL-1', 'utf8');
export const SEAL_MAX_RECEIPTS = 5000;
const DEFAULT_MAX_FEE_WEI = 10n ** 15n; // 0.001 ETH ceiling per seal transaction

const hex = (b) => '0x' + Buffer.from(b).toString('hex');

/** Leaf for one receipt: public facts only, fixed field order. */
export function receiptLeaf(r) {
  const at = new Date(r.created_at).toISOString();
  return keccak256(Buffer.from(
    `velta-receipt-1|${r.id}|${r.model}|${r.tokens_in ?? 0}|${r.tokens_out ?? 0}|${r.cost}|${at}`, 'utf8'));
}

// Sorted-pair Keccak tree (the OpenZeppelin MerkleProof convention): a lone
// node at the end of a layer is carried up unchanged.
const pair = (a, b) => keccak256(Buffer.compare(a, b) <= 0 ? Buffer.concat([a, b]) : Buffer.concat([b, a]));
export function merkle(leaves) {
  if (!leaves.length) throw new Error('no leaves');
  const layers = [leaves];
  while (layers.at(-1).length > 1) {
    const cur = layers.at(-1), next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? pair(cur[i], cur[i + 1]) : cur[i]);
    layers.push(next);
  }
  return { root: layers.at(-1)[0], layers };
}
export function merkleProof(layers, index) {
  const proof = [];
  for (let l = 0; l < layers.length - 1; l++) {
    const sib = index ^ 1;
    if (sib < layers[l].length) proof.push(layers[l][sib]);
    index >>= 1;
  }
  return proof;
}
export const verifyProof = (leaf, proof, root) => proof.reduce((h, p) => pair(h, p), leaf).equals(root);

export function sealCalldata(root, count, periodEnd) {
  const n = Buffer.alloc(4); n.writeUInt32BE(count);
  const t = Buffer.alloc(8); t.writeBigUInt64BE(BigInt(Math.floor(new Date(periodEnd).getTime() / 1000)));
  return hex(Buffer.concat([SEAL_TAG, Buffer.from(String(root).replace(/^0x/, ''), 'hex'), n, t]));
}

export function sealConfig(env = process.env) {
  const raw = String(env.VELTA_SEAL_PRIVATE_KEY || '').trim();
  if (!raw) return { enabled: false };
  try {
    const d = privateKeyFrom(raw);
    const maxFee = /^\d+$/.test(String(env.VELTA_SEAL_MAX_FEE_WEI || '')) ? BigInt(env.VELTA_SEAL_MAX_FEE_WEI) : DEFAULT_MAX_FEE_WEI;
    return { enabled: true, d, address: addressOf(d), maxFee };
  } catch {
    return { enabled: false, misconfigured: true };
  }
}

async function rpc(method, params = [], fetchFn = fetch) {
  const r = await fetchFn(SEAL_CHAIN.rpc, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.error) throw new Error(`${method}: ${j?.error?.message || `HTTP ${r.status}`}`.slice(0, 200));
  return j.result;
}

async function sendSeal(cfg, seal, fetchFn) {
  const from = cfg.address;
  const data = sealCalldata(seal.root, seal.receipts, seal.period_end);
  const [chainId, nonce, gasPrice] = await Promise.all([
    rpc('eth_chainId', [], fetchFn), rpc('eth_getTransactionCount', [from, 'pending'], fetchFn), rpc('eth_gasPrice', [], fetchFn),
  ]);
  if (BigInt(chainId) !== BigInt(SEAL_CHAIN.chain_id)) throw new Error('RPC chain id mismatch');
  const gas = BigInt(await rpc('eth_estimateGas', [{ from, to: from, data, value: '0x0' }], fetchFn)) * 12n / 10n;
  const maxFeePerGas = BigInt(gasPrice) * 2n;
  if (gas * maxFeePerGas > cfg.maxFee) throw new Error('seal fee above VELTA_SEAL_MAX_FEE_WEI; not sent');
  const tx = signEip1559(cfg.d, {
    chainId: SEAL_CHAIN.chain_id, nonce: BigInt(nonce), maxPriorityFeePerGas: 0n, maxFeePerGas,
    gas, to: from, value: 0n, data,
  });
  const hash = await rpc('eth_sendRawTransaction', [tx.raw], fetchFn);
  return String(hash || tx.hash);
}

/**
 * One seal pass. Claims the current hour (the unique period_end makes the
 * claim atomic across server instances), seals everything older, then
 * sends or retries up to three unsent seals and confirms sent ones.
 */
export async function runSeal({ env = process.env, fetchFn = fetch } = {}) {
  const cfg = sealConfig(env);
  if (!cfg.enabled) return { enabled: false, misconfigured: !!cfg.misconfigured };
  const q = await db();
  const id = 's_' + rid(14);
  const claimed = await q`INSERT INTO receipt_seals(id, period_end, receipts, root, chain_id, status)
    VALUES(${id}, date_trunc('hour', now()), 0, '', ${SEAL_CHAIN.chain_id}, 'building')
    ON CONFLICT (period_end) DO NOTHING RETURNING period_end`;
  let built = null;
  if (claimed.length) {
    const rows = await q`UPDATE receipts SET seal_id=${id} WHERE id IN (
        SELECT id FROM receipts WHERE seal_id IS NULL AND created_at < ${claimed[0].period_end}
        ORDER BY created_at, id LIMIT ${SEAL_MAX_RECEIPTS})
      RETURNING id, model, tokens_in, tokens_out, cost, created_at`;
    if (!rows.length) {
      await q`UPDATE receipt_seals SET status='empty' WHERE id=${id}`;
    } else {
      rows.sort((a, b) => (a.id < b.id ? -1 : 1));
      const root = hex(merkle(rows.map(receiptLeaf)).root);
      await q`UPDATE receipt_seals SET receipts=${rows.length}, root=${root}, status='pending' WHERE id=${id}`;
      built = { id, receipts: rows.length, root };
    }
  }
  const results = [];
  const pending = await q`SELECT * FROM receipt_seals WHERE status IN ('pending','failed') AND attempts < 5
    ORDER BY period_end LIMIT 3`;
  for (const s of pending) {
    try {
      const tx = await sendSeal(cfg, s, fetchFn);
      await q`UPDATE receipt_seals SET status='sent', tx_hash=${tx}, attempts=attempts+1, error=NULL, sent_at=now() WHERE id=${s.id}`;
      results.push({ id: s.id, status: 'sent', tx_hash: tx });
    } catch (e) {
      await q`UPDATE receipt_seals SET status='failed', attempts=attempts+1, error=${String(e.message || e).slice(0, 200)} WHERE id=${s.id}`;
      results.push({ id: s.id, status: 'failed' });
    }
  }
  const sent = await q`SELECT id, tx_hash FROM receipt_seals WHERE status='sent' AND sent_at < now() - interval '1 minute'
    ORDER BY sent_at LIMIT 3`;
  for (const s of sent) {
    const rc = await rpc('eth_getTransactionReceipt', [s.tx_hash], fetchFn).catch(() => null);
    if (rc && rc.status === '0x1') {
      await q`UPDATE receipt_seals SET status='confirmed', block_number=${Number(BigInt(rc.blockNumber))}, confirmed_at=now() WHERE id=${s.id}`;
    } else if (rc && rc.status === '0x0') {
      await q`UPDATE receipt_seals SET status='failed', error='transaction reverted' WHERE id=${s.id}`;
    } else {
      await q`UPDATE receipt_seals SET status='failed', error='not mined after 30 minutes'
        WHERE id=${s.id} AND sent_at < now() - interval '30 minutes'`;
    }
  }
  return { enabled: true, address: cfg.address, built, sends: results };
}

// Called after model calls (next/server after()), so seals keep up with
// traffic without a cron job. At most one pass per instance every 5 minutes;
// the hourly claim in runSeal keeps instances from sealing twice.
let lastRun = 0;
export async function maybeSeal() {
  if (!String(process.env.VELTA_SEAL_PRIVATE_KEY || '').trim()) return;
  if (Date.now() - lastRun < 5 * 60 * 1000) return;
  lastRun = Date.now();
  try { await runSeal(); } catch (e) { console.error('seal pass failed:', e?.message || e); }
}

/** Public list of recent seals (no private data: roots and tx hashes only). */
export async function listSeals(limit = 24) {
  const cfg = sealConfig();
  const q = await db();
  const rows = await q`SELECT id, period_end, receipts, root, chain_id, status, tx_hash, block_number, sent_at, confirmed_at
    FROM receipt_seals WHERE status <> 'empty' AND status <> 'building' ORDER BY period_end DESC LIMIT ${limit}`;
  return {
    enabled: cfg.enabled,
    seal_address: cfg.enabled ? cfg.address : null,
    chain: { id: SEAL_CHAIN.chain_id, name: SEAL_CHAIN.name },
    format: 'calldata = "VELTA-SEAL-1" || merkle root (32 bytes) || receipt count (uint32 BE) || hour end (uint64 BE unix seconds); sorted-pair keccak256 tree over receipt leaves',
    leaf: 'keccak256("velta-receipt-1|<receipt id>|<model>|<tokens in>|<tokens out>|<cost micro-credits>|<created_at ISO>")',
    seals: rows,
  };
}

/** Merkle proof for one receipt owned by userId. */
export async function receiptProof(receiptId, userId) {
  const q = await db();
  const [r] = await q`SELECT id, user_id, model, tokens_in, tokens_out, cost, created_at, seal_id FROM receipts WHERE id=${receiptId}`;
  if (!r || r.user_id !== userId) return { found: false };
  if (!r.seal_id) return { found: true, sealed: false, note: 'Receipts are sealed in the first pass after their UTC hour ends.' };
  const [s] = await q`SELECT * FROM receipt_seals WHERE id=${r.seal_id}`;
  const rows = await q`SELECT id, model, tokens_in, tokens_out, cost, created_at FROM receipts WHERE seal_id=${r.seal_id}`;
  rows.sort((a, b) => (a.id < b.id ? -1 : 1));
  const leaves = rows.map(receiptLeaf);
  const { layers, root } = merkle(leaves);
  const index = rows.findIndex((x) => x.id === r.id);
  const proof = merkleProof(layers, index);
  return {
    found: true, sealed: true,
    receipt: { id: r.id, model: r.model, tokens_in: r.tokens_in, tokens_out: r.tokens_out, cost_micro: String(r.cost), created_at: new Date(r.created_at).toISOString() },
    leaf: hex(leaves[index]), proof: proof.map(hex), root: hex(root),
    root_matches_seal: hex(root) === s.root,
    seal: { id: s.id, status: s.status, chain_id: s.chain_id, tx_hash: s.tx_hash, block_number: s.block_number, period_end: s.period_end, receipts: s.receipts },
  };
}

// Seal verification that runs anywhere: in the browser on /verify, in Node,
// in tests. No Node Buffer, no Velta server call: it takes a proof bundle
// (what GET /api/seals?receipt=<id> returns to the receipt's owner) and the
// seal transaction as read from a Robinhood Chain RPC, and checks:
//
//   1. the receipt fields hash to the stated leaf,
//   2. the leaf plus the proof fold to the stated root (sorted-pair keccak),
//   3. the transaction is a seal: from the published seal wallet to itself,
//      on chain 4663, successful, calldata tagged "VELTA-SEAL-1",
//   4. the root in that calldata is the root from step 2, and the receipt
//      was created before the sealed hour ended.
//
// Every step reports pass/fail with the values it compared, so a person can
// redo any of them by hand.

export const SEAL_TAG = 'VELTA-SEAL-1';
export const SEAL_CHAIN_ID = 4663;
export const SEAL_RPC = 'https://rpc.mainnet.chain.robinhood.com';
export const SEAL_EXPLORER = 'https://robinhoodchain.blockscout.com';
// Published on /security and in Velta's ERC-8004 registration file.
export const SEAL_WALLET = '0xfe40ee1de86f7066f75f5eff5dcea5ccfd636362';

// ---- bytes ------------------------------------------------------------------

export function hexToBytes(h) {
  const s = String(h ?? '').replace(/^0x/i, '');
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('not hex');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
export const bytesToHex = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const utf8 = (s) => new TextEncoder().encode(s);
function compare(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}
const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

// ---- keccak-256 (Ethereum's, 0x01 padding), BigInt lanes --------------------

const MASK = (1n << 64n) - 1n;
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROT = [[0, 1, 62, 28, 27], [36, 44, 6, 55, 20], [3, 10, 43, 25, 39], [41, 45, 15, 21, 8], [18, 2, 61, 56, 14]];
const rotl = (v, n) => (n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & MASK);
function keccakF(a) {
  for (let round = 0; round < 24; round++) {
    const c = [], d = [];
    for (let x = 0; x < 5; x++) c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
    for (let x = 0; x < 5; x++) d[x] = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x + 5 * y] ^= d[x];
    const b = new Array(25);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(a[x + 5 * y], ROT[y][x]);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
      a[x + 5 * y] = b[x + 5 * y] ^ ((~b[((x + 1) % 5) + 5 * y] & MASK) & b[((x + 2) % 5) + 5 * y]);
    }
    a[0] ^= RC[round];
  }
}
const RATE = 136;
export function keccak256(data) {
  const state = new Array(25).fill(0n);
  const padded = new Uint8Array(Math.ceil((data.length + 1) / RATE) * RATE);
  padded.set(data);
  padded[data.length] |= 0x01;
  padded[padded.length - 1] |= 0x80;
  const view = new DataView(padded.buffer);
  for (let off = 0; off < padded.length; off += RATE) {
    for (let i = 0; i < RATE / 8; i++) state[i] ^= view.getBigUint64(off + i * 8, true);
    keccakF(state);
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) ov.setBigUint64(i * 8, state[i], true);
  return out;
}

// ---- receipt leaf, proof, calldata -----------------------------------------

/** Same string lib/seal.js receiptLeaf hashes. */
export function leafString(r) {
  const at = new Date(r.created_at).toISOString();
  const cost = r.cost_micro ?? r.cost;
  return `velta-receipt-1|${r.id}|${r.model}|${r.tokens_in ?? 0}|${r.tokens_out ?? 0}|${cost}|${at}`;
}
export const leafOf = (r) => keccak256(utf8(leafString(r)));

export const pair = (a, b) => keccak256(compare(a, b) <= 0 ? concat(a, b) : concat(b, a));
export const foldProof = (leaf, proof) => proof.reduce((h, p) => pair(h, hexToBytes(p)), leaf);

/** Decodes seal calldata: "VELTA-SEAL-1" || root(32) || count(u32 BE) || hour end (u64 BE seconds). */
export function decodeSealCalldata(input) {
  const b = hexToBytes(input);
  const tag = new TextDecoder().decode(b.slice(0, 12));
  if (b.length !== 12 + 32 + 4 + 8 || tag !== SEAL_TAG) return null;
  const v = new DataView(b.buffer);
  return {
    root: bytesToHex(b.slice(12, 44)),
    receipts: v.getUint32(44, false),
    hour_end: new Date(Number(v.getBigUint64(48, false)) * 1000).toISOString(),
  };
}

const lower = (s) => String(s ?? '').toLowerCase();

/**
 * Checks a proof bundle against a seal transaction.
 * tx:      eth_getTransactionByHash result (or null when it was not fetched)
 * receipt: eth_getTransactionReceipt result (or null)
 * Returns { ok, steps: [{ id, label, ok, detail }] }; ok is true only when
 * every step passed, including the on-chain ones.
 */
export function verifyBundle(bundle, { tx = null, receipt = null, sealWallet = SEAL_WALLET } = {}) {
  const steps = [];
  const step = (id, label, ok, detail) => { steps.push({ id, label, ok: !!ok, detail }); return !!ok; };
  try {
    const r = bundle?.receipt;
    if (!r || !bundle.leaf || !Array.isArray(bundle.proof) || !bundle.root || !bundle.seal?.tx_hash) {
      step('bundle', 'Proof bundle is complete', false, 'Needs receipt, leaf, proof, root and seal.tx_hash, as GET /api/seals?receipt=<id> returns them.');
      return { ok: false, steps };
    }
    const leaf = leafOf(r);
    step('leaf', 'Receipt fields hash to the leaf', lower(bytesToHex(leaf)) === lower(bundle.leaf),
      `keccak256("${leafString(r)}") = ${bytesToHex(leaf)}; bundle says ${bundle.leaf}`);
    const root = bytesToHex(foldProof(leaf, bundle.proof));
    step('root', 'Leaf and proof fold to the root', lower(root) === lower(bundle.root),
      `${bundle.proof.length} proof step(s), sorted-pair keccak256 → ${root}; bundle says ${bundle.root}`);

    if (!tx) {
      step('tx', 'Seal transaction read from the chain', false, `Not read yet. Look up ${bundle.seal.tx_hash} on ${SEAL_EXPLORER} and compare its input data with the root above.`);
      return { ok: false, steps };
    }
    step('tx', 'Seal transaction read from the chain', lower(tx.hash) === lower(bundle.seal.tx_hash), `tx ${tx.hash}`);
    const chainId = tx.chainId != null ? Number(BigInt(tx.chainId)) : null;
    step('chain', 'It is on Robinhood Chain (4663)', chainId === SEAL_CHAIN_ID, `chainId ${chainId ?? 'not reported'}`);
    step('wallet', 'Sent by the published seal wallet to itself',
      lower(tx.from) === lower(sealWallet) && lower(tx.to) === lower(sealWallet),
      `from ${tx.from}, to ${tx.to}; published seal wallet ${sealWallet}`);
    if (receipt) step('status', 'The transaction succeeded', receipt.status === '0x1' || receipt.status === 1, `status ${receipt.status}, block ${receipt.blockNumber != null ? Number(BigInt(receipt.blockNumber)) : '?'}`);
    const seal = decodeSealCalldata(tx.input || tx.data || '0x');
    if (!step('calldata', 'Input data is a Velta seal', !!seal, seal ? `"${SEAL_TAG}", ${seal.receipts} receipt(s), hour ending ${seal.hour_end}` : 'Input data does not start with "VELTA-SEAL-1" or has the wrong length')) {
      return { ok: false, steps };
    }
    step('match', 'The on-chain root is the root of this proof', lower(seal.root) === lower(root), `on-chain ${seal.root}; from the proof ${root}`);
    step('time', 'The receipt was created before the sealed hour ended', new Date(r.created_at) < new Date(seal.hour_end), `created ${new Date(r.created_at).toISOString()}, hour end ${seal.hour_end}`);
  } catch (e) {
    step('error', 'Verification ran', false, String(e?.message || e));
  }
  return { ok: steps.length > 0 && steps.every((s) => s.ok), steps };
}

/** Reads the seal transaction straight from a Robinhood Chain RPC. */
export async function readSealTx(hash, { rpc = SEAL_RPC, fetchFn = fetch } = {}) {
  const call = async (method) => {
    const r = await fetchFn(rpc, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [hash] }),
    });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || 'RPC error');
    return j.result;
  };
  const [tx, receipt] = await Promise.all([call('eth_getTransactionByHash'), call('eth_getTransactionReceipt')]);
  if (!tx) throw new Error('The RPC does not know this transaction');
  return { tx, receipt };
}

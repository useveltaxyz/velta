import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { keccak256 as serverKeccak } from '../lib/tools-keccak.js';
import { merkle, merkleProof } from '../lib/merkle.js';
import {
  SEAL_WALLET, bytesToHex, decodeSealCalldata, foldProof, keccak256, leafOf, leafString, readSealTx, verifyBundle,
} from '../lib/verify-core.js';

// Same leaf string as lib/seal.js receiptLeaf (seal.js imports the database,
// so the string is rebuilt here and pinned by the source check below).
const serverLeaf = (r) => serverKeccak(Buffer.from(
  `velta-receipt-1|${r.id}|${r.model}|${r.tokens_in ?? 0}|${r.tokens_out ?? 0}|${r.cost}|${new Date(r.created_at).toISOString()}`, 'utf8'));

test('verify: seal.js still hashes the leaf string this page rebuilds', () => {
  const src = fs.readFileSync(new URL('../lib/seal.js', import.meta.url), 'utf8');
  assert.ok(src.includes('`velta-receipt-1|${r.id}|${r.model}|${r.tokens_in ?? 0}|${r.tokens_out ?? 0}|${r.cost}|${at}`'));
  assert.ok(src.includes("SEAL_TAG = Buffer.from('VELTA-SEAL-1'"));
});

test('verify: browser keccak matches the server keccak', () => {
  for (const s of ['', 'abc', 'velta', 'x'.repeat(135), 'x'.repeat(136), 'x'.repeat(300)]) {
    assert.equal(bytesToHex(keccak256(new TextEncoder().encode(s))), '0x' + serverKeccak(Buffer.from(s)).toString('hex'), s.length + ' bytes');
  }
  assert.equal(bytesToHex(keccak256(new Uint8Array())), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
});

const rows = [
  { id: 'r_a', model: 'openai/gpt-4o-mini', tokens_in: 10, tokens_out: 20, cost: '8', created_at: '2026-12-20T14:01:00Z' },
  { id: 'r_b', model: 'tool:text-stats', tokens_in: 0, tokens_out: 0, cost: '0', created_at: '2026-12-20T14:20:00Z' },
  { id: 'r_c', model: 'tool:slugify', tokens_in: 0, tokens_out: 0, cost: '0', created_at: '2026-12-20T14:30:00Z' },
];
const leaves = rows.map(serverLeaf);
const { root, layers } = merkle(leaves);
const hourEnd = '2026-12-20T15:00:00.000Z';
function calldata(rootBuf, count, end) {
  const n = Buffer.alloc(4); n.writeUInt32BE(count);
  const t = Buffer.alloc(8); t.writeBigUInt64BE(BigInt(Date.parse(end) / 1000));
  return '0x' + Buffer.concat([Buffer.from('VELTA-SEAL-1'), rootBuf, n, t]).toString('hex');
}
const TX = '0x' + 'ab'.repeat(32);
function bundleFor(i) {
  const r = rows[i];
  return {
    found: true, sealed: true,
    receipt: { id: r.id, model: r.model, tokens_in: r.tokens_in, tokens_out: r.tokens_out, cost_micro: r.cost, created_at: r.created_at },
    leaf: '0x' + leaves[i].toString('hex'),
    proof: merkleProof(layers, i).map((p) => '0x' + p.toString('hex')),
    root: '0x' + root.toString('hex'),
    seal: { tx_hash: TX, chain_id: 4663 },
  };
}
const goodTx = { hash: TX, chainId: '0x1237', from: SEAL_WALLET, to: SEAL_WALLET, input: calldata(root, 3, hourEnd) };
const goodRcpt = { status: '0x1', blockNumber: '0x10' };

test('verify: every receipt in a real tree verifies end to end', () => {
  for (let i = 0; i < rows.length; i++) {
    const out = verifyBundle(bundleFor(i), { tx: goodTx, receipt: goodRcpt });
    assert.equal(out.ok, true, JSON.stringify(out.steps.filter((s) => !s.ok)));
    assert.deepEqual(out.steps.map((s) => s.id), ['leaf', 'root', 'tx', 'chain', 'wallet', 'status', 'calldata', 'match', 'time']);
  }
  assert.equal(leafString(bundleFor(0).receipt), 'velta-receipt-1|r_a|openai/gpt-4o-mini|10|20|8|2026-12-20T14:01:00.000Z');
  assert.deepEqual(decodeSealCalldata(goodTx.input), { root: '0x' + root.toString('hex'), receipts: 3, hour_end: hourEnd });
  assert.equal(bytesToHex(foldProof(leafOf(bundleFor(1).receipt), bundleFor(1).proof)), '0x' + root.toString('hex'));
});

const failed = (out) => out.steps.filter((s) => !s.ok).map((s) => s.id);

test('verify: any tampering fails the right step', () => {
  const b = bundleFor(0);
  assert.deepEqual(failed(verifyBundle({ ...b, receipt: { ...b.receipt, cost_micro: '1' } }, { tx: goodTx, receipt: goodRcpt })), ['leaf', 'root', 'match']);
  assert.deepEqual(failed(verifyBundle({ ...b, proof: [...b.proof].reverse().map((p, i) => (i === 0 ? '0x' + '00'.repeat(32) : p)) }, { tx: goodTx, receipt: goodRcpt })), ['root', 'match']);
  assert.deepEqual(failed(verifyBundle(b, { tx: { ...goodTx, from: '0x' + '11'.repeat(20) }, receipt: goodRcpt })), ['wallet']);
  assert.deepEqual(failed(verifyBundle(b, { tx: { ...goodTx, chainId: '0x1' }, receipt: goodRcpt })), ['chain']);
  assert.deepEqual(failed(verifyBundle(b, { tx: goodTx, receipt: { status: '0x0' } })), ['status']);
  assert.deepEqual(failed(verifyBundle(b, { tx: { ...goodTx, input: calldata(Buffer.alloc(32, 7), 3, hourEnd) }, receipt: goodRcpt })), ['match']);
  assert.deepEqual(failed(verifyBundle(b, { tx: { ...goodTx, input: calldata(root, 3, '2026-12-20T14:00:00Z') }, receipt: goodRcpt })), ['time']);
  assert.deepEqual(failed(verifyBundle(b, { tx: { ...goodTx, input: '0xdeadbeef' }, receipt: goodRcpt })), ['calldata']);
});

test('verify: without the chain it never says verified', () => {
  const out = verifyBundle(bundleFor(2));
  assert.equal(out.ok, false);
  assert.deepEqual(failed(out), ['tx']);
  assert.equal(verifyBundle({}).ok, false);
  assert.equal(verifyBundle({ receipt: {}, leaf: 'zz', proof: [], root: '0x', seal: { tx_hash: TX } }).ok, false);
});

test('verify: reads the transaction and its receipt from the RPC', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    const { method } = JSON.parse(init.body);
    calls.push([url, method]);
    return { json: async () => ({ result: method === 'eth_getTransactionByHash' ? goodTx : goodRcpt }) };
  };
  const got = await readSealTx(TX, { fetchFn });
  assert.equal(got.tx.hash, TX);
  assert.deepEqual(calls.map((c) => c[1]).sort(), ['eth_getTransactionByHash', 'eth_getTransactionReceipt']);
  assert.ok(calls.every((c) => c[0] === 'https://rpc.mainnet.chain.robinhood.com'));
  await assert.rejects(readSealTx(TX, { fetchFn: async () => ({ json: async () => ({ result: null }) }) }), /does not know/);
});

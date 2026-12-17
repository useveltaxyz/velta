import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHourlyBatch, buildMerkleTree, canonicalJson, canonicalReceipt, generateSalt, hashPrompt, hourIdOf, leafHash, merkleProof, verifyProof } from '../lib/receipts.js';

const HOUR = 1_700_000_000 - (1_700_000_000 % 3600);
const salt = '11'.repeat(32);
const receipt = (id, over = {}) => ({
  id, createdAt: HOUR + 60, model: 'openai/gpt-4o-mini', tier: 'fast',
  tokensIn: 100, tokensOut: 50, costMicro: 1234,
  promptHash: hashPrompt([{ role: 'user', content: `hello ${id}` }], salt), ...over,
});

test('canonical JSON sorts keys and rejects floats/undefined', () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null] }), '{"a":[true,null],"b":1}');
  assert.throws(() => canonicalJson({ a: 1.5 }));
  assert.throws(() => canonicalJson({ a: undefined }));
});

test('salted prompt hash: stable per salt, different across salts, no raw prompt', () => {
  const m = [{ role: 'user', content: 'secret question' }];
  assert.equal(hashPrompt(m, salt), hashPrompt(m, salt));
  assert.notEqual(hashPrompt(m, salt), hashPrompt(m, '22'.repeat(32)));
  assert.match(hashPrompt(m, generateSalt()), /^[0-9a-f]{64}$/);
  assert.throws(() => hashPrompt(m, 'abcd')); // salt too short
});

test('receipt allowlist rejects raw prompt, email and floats', () => {
  assert.throws(() => canonicalReceipt(receipt('r1', { prompt: 'hi' })), /not allowed/);
  assert.throws(() => canonicalReceipt(receipt('r1', { email: 'a@b.c' })), /not allowed/);
  assert.throws(() => canonicalReceipt(receipt('r1', { costMicro: 1.5 })));
  assert.throws(() => canonicalReceipt(receipt('r1', { costMicro: -1 })));
  assert.equal(canonicalReceipt(receipt('r1', { costMicro: 9007199254740993n })).costMicro, '9007199254740993');
});

test('leaf hash is order-independent in input keys and sensitive to cost', () => {
  const a = receipt('r1');
  const shuffled = Object.fromEntries(Object.entries(a).reverse());
  assert.equal(leafHash(a), leafHash(shuffled));
  assert.notEqual(leafHash(a), leafHash(receipt('r1', { costMicro: 1235 })));
});

test('merkle proofs verify for every leaf, sizes 1..9, and fail when tampered', () => {
  for (let n = 1; n <= 9; n++) {
    const leaves = Array.from({ length: n }, (_, i) => leafHash(receipt(`r${i}`)));
    const tree = buildMerkleTree(leaves);
    leaves.forEach((leaf, i) => {
      assert.ok(verifyProof(tree.root, leaf, merkleProof(tree, i)), `n=${n} i=${i}`);
      assert.equal(verifyProof(tree.root, leafHash(receipt('evil')), merkleProof(tree, i)), false);
    });
  }
  assert.throws(() => buildMerkleTree([]));
});

test('hourly batch sorts, rejects duplicates and other hours', () => {
  const hourId = hourIdOf(HOUR + 60);
  const a = buildHourlyBatch([receipt('r2'), receipt('r1'), receipt('r3')], hourId);
  const b = buildHourlyBatch([receipt('r1'), receipt('r3'), receipt('r2')], hourId);
  assert.equal(a.root, b.root);
  assert.equal(a.leafCount, 3);
  const p = a.proofFor('r2');
  assert.ok(verifyProof(a.root, p.leaf, p.proof));
  assert.throws(() => buildHourlyBatch([receipt('r1'), receipt('r1')], hourId), /duplicate/);
  assert.throws(() => buildHourlyBatch([receipt('r1', { createdAt: HOUR + 3600 })], hourId), /not in hour/);
});

test('cross-language vector (same constants asserted in contracts/test)', () => {
  const batch = buildHourlyBatch([receipt('r1'), receipt('r2'), receipt('r3')], hourIdOf(HOUR + 60));
  // Printed values are pinned in Velta.t.sol; if this changes, both must.
  assert.equal(batch.root, VECTOR.root);
  assert.deepEqual(batch.proofFor('r2'), VECTOR.r2);
});

const VECTOR = {
  root: '7970c7855f502cfdbee574f6f4a30db1b725ce9547e77985942e865d46ee822e',
  r2: {
    leaf: '199c6a9883ba7822a95639fd609471eeb03648deca171f1a18066a4ba0cad7df', index: 1,
    proof: [
      { sibling: '663aee8950b5c27a8cc4456a331a26bef72a028950c3623dd31621c680c684ac', siblingIsRight: false },
      { sibling: 'ad58c099c9eb9a7d78d5ba4a8c641b9096b2fe2660d563d13e8761bb5f48af2f', siblingIsRight: true },
    ],
  },
};

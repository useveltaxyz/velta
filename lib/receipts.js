// Velta receipt commitments and Merkle proofs. Local library code only:
// nothing here talks to a chain, anchors a root, or stores a raw prompt.
//
// Hash choice: SHA-256, because Node has it natively and Solidity has a
// sha256() precompile, so the JS tree and contracts/src/ReceiptAnchor.sol
// verify the exact same bytes. (Node's "sha3-256" is NOT keccak256.)
// Domain separation: leaf = sha256(0x00 || canonical), node =
// sha256(0x01 || left || right). Pairs are positional (not sorted) and an
// odd node is promoted unchanged, never duplicated.
import crypto from 'node:crypto';

export const RECEIPT_VERSION = 1;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();
const HEX64 = /^[0-9a-f]{64}$/;

function bad(msg) { const e = new Error(msg); e.code = 'invalid_receipt'; return e; }

// Canonical JSON: sorted keys, no floats, no undefined, no bigint surprises.
// Money and counts travel as decimal strings or safe integers only.
export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw bad('canonical JSON allows safe integers only, no floats');
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  throw bad('canonical JSON: unsupported value');
}

export const generateSalt = () => crypto.randomBytes(32).toString('hex');

// Salted prompt commitment. The raw prompt is hashed in memory and never
// returned or stored by this module. The per-receipt salt (>=16 bytes) must
// be kept privately alongside the receipt if the user ever wants to prove
// "this prompt produced this receipt"; without the salt the hash is not
// dictionary-attackable, and it is also useless for loop detection (that
// needs a separate deterministic keyed hash, deliberately not this one).
export function hashPrompt(messages, saltHex) {
  if (!Array.isArray(messages) || !messages.length) throw bad('messages required');
  if (typeof saltHex !== 'string' || !/^[0-9a-f]{32,}$/.test(saltHex) || saltHex.length % 2) {
    throw bad('salt must be at least 16 bytes of lowercase hex');
  }
  const clean = messages.map((m) => {
    if (!m || typeof m.role !== 'string' || typeof m.content !== 'string') throw bad('message needs role and content strings');
    return { content: m.content, role: m.role };
  });
  return crypto.createHmac('sha256', Buffer.from(saltHex, 'hex'))
    .update('velta:prompt:v1\n').update(canonicalJson(clean)).digest('hex');
}

const intString = (v, name) => {
  const s = typeof v === 'bigint' ? v.toString() : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v;
  if (typeof s !== 'string' || !/^(0|[1-9][0-9]*)$/.test(s)) throw bad(`${name} must be a non-negative integer`);
  return s;
};

// Allowlisted receipt shape. No email, no raw prompt, no API key, no answer.
// subjectHash, if used, must already be a hash — never a user id in clear
// beyond what the caller accepts publishing in a proof.
export function canonicalReceipt(r) {
  if (!r || typeof r !== 'object') throw bad('receipt object required');
  const allowed = new Set(['id', 'createdAt', 'model', 'tier', 'tokensIn', 'tokensOut', 'costMicro', 'promptHash', 'subjectHash']);
  for (const k of Object.keys(r)) if (!allowed.has(k)) throw bad(`receipt field not allowed: ${k}`);
  if (typeof r.id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(r.id)) throw bad('bad receipt id');
  if (!Number.isSafeInteger(r.createdAt) || r.createdAt <= 0) throw bad('createdAt must be unix seconds');
  if (typeof r.model !== 'string' || !r.model || r.model.length > 200) throw bad('bad model');
  if (r.tier !== undefined && r.tier !== null && (typeof r.tier !== 'string' || r.tier.length > 32)) throw bad('bad tier');
  if (!HEX64.test(r.promptHash || '')) throw bad('promptHash must be 64 lowercase hex chars');
  if (r.subjectHash !== undefined && r.subjectHash !== null && !HEX64.test(r.subjectHash)) throw bad('subjectHash must be 64 lowercase hex chars');
  return {
    costMicro: intString(r.costMicro, 'costMicro'),
    createdAt: r.createdAt,
    id: r.id,
    model: r.model,
    promptHash: r.promptHash,
    subjectHash: r.subjectHash ?? null,
    tier: r.tier ?? null,
    tokensIn: intString(r.tokensIn, 'tokensIn'),
    tokensOut: intString(r.tokensOut, 'tokensOut'),
    v: RECEIPT_VERSION,
  };
}

const leafOfCanonical = (c) => sha256(Buffer.concat([
  Buffer.from([0x00]), Buffer.from(`velta:receipt:v1\n${canonicalJson(c)}`, 'utf8'),
])).toString('hex');
export const leafHash = (receipt) => leafOfCanonical(canonicalReceipt(receipt));

export const hourIdOf = (unixSeconds) => {
  if (!Number.isSafeInteger(unixSeconds) || unixSeconds <= 0) throw bad('unix seconds required');
  return Math.floor(unixSeconds / 3600);
};

const nodeHash = (l, r) => sha256(Buffer.concat([Buffer.from([0x01]), Buffer.from(l, 'hex'), Buffer.from(r, 'hex')])).toString('hex');
const checkLeaf = (h) => { if (!HEX64.test(h || '')) throw bad('leaf must be 64 lowercase hex chars'); return h; };

export function buildMerkleTree(leaves) {
  if (!Array.isArray(leaves) || !leaves.length) throw bad('at least one leaf required (empty hours are not anchored)');
  const levels = [leaves.map(checkLeaf)];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1]; const next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? nodeHash(cur[i], cur[i + 1]) : cur[i]);
    levels.push(next);
  }
  return { root: levels[levels.length - 1][0], levels, leafCount: leaves.length };
}

export function merkleProof(tree, index) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= tree.leafCount) throw bad('proof index out of range');
  const proof = []; let i = index;
  for (let l = 0; l < tree.levels.length - 1; l++) {
    const cur = tree.levels[l];
    if (i % 2 === 1) proof.push({ sibling: cur[i - 1], siblingIsRight: false });
    else if (i + 1 < cur.length) proof.push({ sibling: cur[i + 1], siblingIsRight: true });
    // else: promoted odd node, no proof step at this level
    i = Math.floor(i / 2);
  }
  return proof;
}

export function verifyProof(root, leaf, proof) {
  if (!HEX64.test(root || '') || !HEX64.test(leaf || '') || !Array.isArray(proof)) return false;
  let h = leaf;
  for (const step of proof) {
    if (!step || !HEX64.test(step.sibling || '') || typeof step.siblingIsRight !== 'boolean') return false;
    h = step.siblingIsRight ? nodeHash(h, step.sibling) : nodeHash(step.sibling, h);
  }
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(root, 'hex'));
}

// One UTC hour of receipts -> anchor payload. Receipts are sorted by id so
// the root does not depend on database row order; duplicates and receipts
// from another hour are rejected rather than silently dropped.
export function buildHourlyBatch(receipts, hourId) {
  if (!Array.isArray(receipts) || !receipts.length) throw bad('at least one receipt required');
  const canon = receipts.map(canonicalReceipt);
  const ids = new Set();
  for (const r of canon) {
    if (hourIdOf(r.createdAt) !== hourId) throw bad(`receipt ${r.id} is not in hour ${hourId}`);
    if (ids.has(r.id)) throw bad(`duplicate receipt ${r.id}`);
    ids.add(r.id);
  }
  canon.sort((a, b) => (a.id < b.id ? -1 : 1));
  const leaves = canon.map(leafOfCanonical);
  const tree = buildMerkleTree(leaves);
  return {
    hourId, root: tree.root, leafCount: tree.leafCount, receipts: canon, leaves, tree,
    proofFor(id) {
      const i = canon.findIndex((r) => r.id === id);
      if (i < 0) throw bad('receipt not in batch');
      return { leaf: leaves[i], index: i, proof: merkleProof(tree, i) };
    },
  };
}

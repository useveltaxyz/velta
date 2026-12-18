// Minimal EVM signer for the receipt seal: secp256k1 ECDSA with RFC 6979
// deterministic nonces, low-s, and EIP-1559 (type 2) transaction encoding.
// No dependency on purpose: the app ships only next, react and the Neon
// driver. The private key only ever comes from operator env
// (VELTA_SEAL_PRIVATE_KEY) and is never logged, returned or stored.
import crypto from 'node:crypto';
import { keccak256 } from './tools-keccak.js';

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
];

const mod = (a, m = P) => ((a % m) + m) % m;
function powmod(b, e, m) {
  let r = 1n; b = mod(b, m);
  while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; }
  return r;
}
const inv = (a, m = P) => powmod(a, m - 2n, m);

// Jacobian coordinates keep scalar multiplication to one inversion.
function jDouble([x, y, z]) {
  if (y === 0n) return [0n, 1n, 0n];
  const s = mod(4n * x * y * y), m = mod(3n * x * x);
  const x2 = mod(m * m - 2n * s), y2 = mod(m * (s - x2) - 8n * y * y * y * y);
  return [x2, y2, mod(2n * y * z)];
}
function jAdd(p, q) {
  if (p[2] === 0n) return q;
  if (q[2] === 0n) return p;
  const z1z1 = mod(p[2] * p[2]), z2z2 = mod(q[2] * q[2]);
  const u1 = mod(p[0] * z2z2), u2 = mod(q[0] * z1z1);
  const s1 = mod(p[1] * q[2] * z2z2), s2 = mod(q[1] * p[2] * z1z1);
  if (u1 === u2) return s1 === s2 ? jDouble(p) : [0n, 1n, 0n];
  const h = mod(u2 - u1), r = mod(s2 - s1), h2 = mod(h * h), h3 = mod(h2 * h);
  const x3 = mod(r * r - h3 - 2n * u1 * h2);
  return [x3, mod(r * (u1 * h2 - x3) - s1 * h3), mod(h * p[2] * q[2])];
}
function mul(k, [x, y] = G) {
  let r = [0n, 1n, 0n], a = [x, y, 1n];
  for (; k > 0n; k >>= 1n) { if (k & 1n) r = jAdd(r, a); a = jDouble(a); }
  if (r[2] === 0n) return null;
  const zi = inv(r[2]), zi2 = mod(zi * zi);
  return [mod(r[0] * zi2), mod(r[1] * zi2 * zi)];
}

const toBig = (buf) => BigInt('0x' + (Buffer.from(buf).toString('hex') || '0'));
const to32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');

export function privateKeyFrom(hex) {
  const s = String(hex || '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(s)) throw new Error('VELTA_SEAL_PRIVATE_KEY must be 32 bytes of hex');
  const d = BigInt('0x' + s);
  if (d <= 0n || d >= N) throw new Error('VELTA_SEAL_PRIVATE_KEY is out of range');
  return d;
}

export function addressOf(d) {
  const [x, y] = mul(d);
  return '0x' + keccak256(Buffer.concat([to32(x), to32(y)])).subarray(12).toString('hex');
}

// RFC 6979 section 3.2 with HMAC-SHA256, over a 32-byte digest.
function rfc6979(d, digest) {
  const x = to32(d), h1 = to32(mod(toBig(digest), N));
  let v = Buffer.alloc(32, 1), k = Buffer.alloc(32, 0);
  const hmac = (key, ...parts) => crypto.createHmac('sha256', key).update(Buffer.concat(parts)).digest();
  k = hmac(k, v, Buffer.from([0]), x, h1); v = hmac(k, v);
  k = hmac(k, v, Buffer.from([1]), x, h1); v = hmac(k, v);
  for (;;) {
    v = hmac(k, v);
    const t = toBig(v);
    if (t > 0n && t < N) return t;
    k = hmac(k, v, Buffer.from([0])); v = hmac(k, v);
  }
}

/** Sign a 32-byte digest: { r, s, yParity }, low-s normalized. */
export function signDigest(d, digest) {
  if (digest.length !== 32) throw new Error('digest must be 32 bytes');
  const z = toBig(digest);
  for (let extra = 0; extra < 8; extra++) {
    const k = rfc6979(d, extra ? keccak256(Buffer.concat([digest, Buffer.from([extra])])) : digest);
    const R = mul(k);
    const r = mod(R[0], N);
    if (r === 0n) continue;
    let s = mod(inv(k, N) * (z + r * d), N);
    if (s === 0n) continue;
    let yParity = Number(R[1] & 1n) ^ (R[0] >= N ? 2 : 0);
    if (s > N / 2n) { s = N - s; yParity ^= 1; }
    if (yParity > 1) continue; // r overflowed n: astronomically rare, try another k
    return { r, s, yParity };
  }
  throw new Error('could not sign');
}

/** Recover the signer address from a digest and signature (self-check). */
export function recoverAddress(digest, { r, s, yParity }) {
  const x = r, alpha = mod(x * x * x + 7n), beta = powmod(alpha, (P + 1n) / 4n, P);
  const y = (beta & 1n) === BigInt(yParity) ? beta : P - beta;
  const ri = inv(r, N), z = toBig(digest);
  const sR = mul(mod(s * ri, N), [x, y]);
  const zG = mul(mod((N - z) * ri, N));
  const sum = jAdd([sR[0], sR[1], 1n], [zG[0], zG[1], 1n]);
  const zi = inv(sum[2]), zi2 = mod(zi * zi);
  const Q = [mod(sum[0] * zi2), mod(sum[1] * zi2 * zi)];
  return '0x' + keccak256(Buffer.concat([to32(Q[0]), to32(Q[1])])).subarray(12).toString('hex');
}

/* ---------------- RLP and EIP-1559 ---------------- */

const bytesOf = (v) => {
  if (Buffer.isBuffer(v)) return v;
  if (typeof v === 'bigint' || typeof v === 'number') {
    const n = BigInt(v);
    if (n === 0n) return Buffer.alloc(0);
    const h = n.toString(16);
    return Buffer.from(h.length % 2 ? '0' + h : h, 'hex');
  }
  if (typeof v === 'string') return Buffer.from(v.replace(/^0x/i, ''), 'hex');
  throw new Error('unsupported rlp value');
};
const lenPrefix = (len, short) => {
  if (len < 56) return Buffer.from([short + len]);
  const l = bytesOf(BigInt(len));
  return Buffer.concat([Buffer.from([short + 55 + l.length]), l]);
};
export function rlp(v) {
  if (Array.isArray(v)) {
    const body = Buffer.concat(v.map(rlp));
    return Buffer.concat([lenPrefix(body.length, 0xc0), body]);
  }
  const b = bytesOf(v);
  if (b.length === 1 && b[0] < 0x80) return b;
  return Buffer.concat([lenPrefix(b.length, 0x80), b]);
}

/**
 * Sign an EIP-1559 transaction. tx: { chainId, nonce, maxPriorityFeePerGas,
 * maxFeePerGas, gas, to, value, data } (bigints / 0x hex). Returns the raw
 * transaction as 0x hex and its hash.
 */
export function signEip1559(d, tx) {
  const fields = [
    BigInt(tx.chainId), BigInt(tx.nonce), BigInt(tx.maxPriorityFeePerGas), BigInt(tx.maxFeePerGas),
    BigInt(tx.gas), tx.to, BigInt(tx.value || 0), tx.data || '0x', [],
  ];
  const unsigned = Buffer.concat([Buffer.from([2]), rlp(fields)]);
  const sig = signDigest(d, keccak256(unsigned));
  const raw = Buffer.concat([Buffer.from([2]), rlp([...fields, BigInt(sig.yParity), sig.r, sig.s])]);
  return { raw: '0x' + raw.toString('hex'), hash: '0x' + keccak256(raw).toString('hex'), signature: sig, signingHash: keccak256(unsigned) };
}

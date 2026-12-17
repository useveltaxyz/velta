// Keccak-256 (the Ethereum hash, NOT FIPS SHA3-256 — Node's crypto only has
// the latter, and they differ in the padding domain byte).
//
// Small BigInt implementation of Keccak-f[1600] with rate 1088, capacity 512
// and the original 0x01 domain padding. Inputs here are short (names,
// signatures, tool arguments capped well below 8 KiB), so clarity beats
// speed. Verified against published vectors in tests/tools-extra.test.js:
// keccak256(""), keccak256("abc"), the ERC-20 transfer selector and the ENS
// namehash of "eth".

const MASK = (1n << 64n) - 1n;

// Round constants, Keccak-f[1600].
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

// Rotation offsets r[x][y], stored by row y.
const ROT = [
  [0, 1, 62, 28, 27],
  [36, 44, 6, 55, 20],
  [3, 10, 43, 25, 39],
  [41, 45, 15, 21, 8],
  [18, 2, 61, 56, 14],
];

const rotl = (v, n) => (n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & MASK);

function keccakF(a) {
  for (let round = 0; round < 24; round++) {
    // Theta
    const c = [];
    const d = [];
    for (let x = 0; x < 5; x++) c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
    for (let x = 0; x < 5; x++) d[x] = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x + 5 * y] ^= d[x];
    // Rho + Pi: B[y][2x+3y] = rot(A[x][y], r[x][y])
    const b = new Array(25);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(a[x + 5 * y], ROT[y][x]);
    }
    // Chi
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        a[x + 5 * y] = b[x + 5 * y] ^ ((~b[((x + 1) % 5) + 5 * y] & MASK) & b[((x + 2) % 5) + 5 * y]);
      }
    }
    // Iota
    a[0] ^= RC[round];
  }
  return a;
}

const RATE = 136; // bytes, for 256-bit output

/** Keccak-256 of a Buffer/Uint8Array. Returns a 32-byte Buffer. */
export function keccak256(input) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const state = new Array(25).fill(0n);
  // pad10*1 with the Keccak 0x01 domain byte (SHA3 would use 0x06).
  const padded = Buffer.alloc(Math.ceil((data.length + 1) / RATE) * RATE);
  data.copy(padded);
  padded[data.length] |= 0x01;
  padded[padded.length - 1] |= 0x80;
  for (let off = 0; off < padded.length; off += RATE) {
    for (let i = 0; i < RATE / 8; i++) {
      state[i] ^= padded.readBigUInt64LE(off + i * 8);
    }
    keccakF(state);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(state[i], i * 8);
  return out;
}

export const keccak256Hex = (input) => `0x${keccak256(input).toString('hex')}`;

/** 4-byte function selector for a canonical signature, e.g. transfer(address,uint256). */
export const functionSelector = (signature) => keccak256Hex(Buffer.from(signature, 'utf8')).slice(0, 10);

/**
 * ENS namehash (EIP-137). The caller validates/normalises the name first;
 * this only hashes labels right to left.
 */
export function ensNamehash(name) {
  let node = Buffer.alloc(32);
  if (name) {
    for (const label of name.split('.').reverse()) {
      node = keccak256(Buffer.concat([node, keccak256(Buffer.from(label, 'utf8'))]));
    }
  }
  return `0x${node.toString('hex')}`;
}

/** EIP-55 checksummed form of a lowercase 0x address. */
export function checksumAddress(address) {
  const lower = address.toLowerCase().replace(/^0x/, '');
  const hash = keccak256(Buffer.from(lower, 'ascii')).toString('hex');
  return `0x${[...lower].map((ch, i) => (parseInt(hash[i], 16) >= 8 ? ch.toUpperCase() : ch)).join('')}`;
}

// Sorted-pair Keccak Merkle tree shared by receipt seals and daily statements.
import { keccak256 } from './tools-keccak.js';

// Sorted-pair Keccak tree (the OpenZeppelin MerkleProof convention): a lone
// node at the end of a layer is carried up unchanged.
export const pair = (a, b) => keccak256(Buffer.compare(a, b) <= 0 ? Buffer.concat([a, b]) : Buffer.concat([b, a]));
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

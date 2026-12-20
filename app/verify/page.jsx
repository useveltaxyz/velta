import { Shell } from '../status/shell.jsx';
import VerifyClient from './verify-client.jsx';
import '../status/shell.css';
import './verify.css';

export const metadata = {
  title: 'Verify a Velta receipt — The money layer for AI agents.',
  description: 'Check a Velta receipt against its seal on Robinhood Chain, in your browser, without trusting Velta.',
};

const SNIPPET = `// npm i ethers   (v6)   then: node verify.mjs proof.json
import { readFileSync } from 'node:fs';
import { JsonRpcProvider, keccak256, toUtf8Bytes, concat, getBytes, toUtf8String } from 'ethers';

const b = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const r = b.receipt;
const leafStr = ['velta-receipt-1', r.id, r.model, r.tokens_in ?? 0, r.tokens_out ?? 0,
  r.cost_micro, new Date(r.created_at).toISOString()].join('|');
const pair = (a, c) => keccak256(Buffer.compare(Buffer.from(getBytes(a)), Buffer.from(getBytes(c))) <= 0 ? concat([a, c]) : concat([c, a]));
const root = b.proof.reduce(pair, keccak256(toUtf8Bytes(leafStr)));

const tx = await new JsonRpcProvider('https://rpc.mainnet.chain.robinhood.com').getTransaction(b.seal.tx_hash);
const data = getBytes(tx.data);
console.log('tag      ', toUtf8String(data.slice(0, 12)));          // VELTA-SEAL-1
console.log('from/to  ', tx.from, tx.to);                         // the seal wallet, twice
console.log('on-chain ', '0x' + Buffer.from(data.slice(12, 44)).toString('hex'));
console.log('computed ', root);                                    // must equal on-chain`;

export default function Verify() {
  return (
    <Shell current="/verify">
      <p className="eb">Verify a receipt</p>
      <h1>Don&apos;t trust Velta. <i>Check the chain.</i></h1>
      <p className="lede">
        <b>Every Velta call writes a receipt, and every hour the receipts are hashed into a Merkle tree
        whose root is written to Robinhood Chain.</b> This page checks one receipt against that root,
        in your browser: it hashes the receipt, folds the proof, reads the seal transaction from a public
        Robinhood Chain RPC, and compares.
      </p>
      <p className="note">
        What a seal proves: the receipt existed, with these exact fields, before that hour ended, and
        nobody can change it afterwards without the root no longer matching. It does not prove that a
        model&apos;s answer was correct. The seal wallet is one hot key: a stolen key could write a false
        root for new receipts, never change an old one.
      </p>
      <VerifyClient />
      <h2>Check it without this page</h2>
      <p className="mute">
        This page is Velta&apos;s code, so here is the same check with no Velta code at all. Save your proof
        as <code>proof.json</code> (the Download button above, or <code>GET /api/seals?receipt=&lt;id&gt;</code>{' '}
        with your key) and run:
      </p>
      <pre>{SNIPPET}</pre>
      <h2>The format</h2>
      <ul className="mute">
        <li><b>Leaf:</b> <code>keccak256(&quot;velta-receipt-1|id|model|tokens in|tokens out|cost in micro-credits|created_at ISO&quot;)</code></li>
        <li><b>Tree:</b> sorted-pair keccak256 (the OpenZeppelin MerkleProof convention); a lone node is carried up.</li>
        <li><b>Seal transaction:</b> zero-value, from the seal wallet to itself on chain 4663, input data{' '}
          <code>&quot;VELTA-SEAL-1&quot; ‖ root (32 bytes) ‖ receipt count (uint32) ‖ hour end (uint64 unix seconds)</code>.</li>
        <li><b>Recent seals:</b> <a href="/api/seals"><code>/api/seals</code></a>. Daily statements: <a href="/api/statements"><code>/api/statements</code></a>.</li>
      </ul>
    </Shell>
  );
}

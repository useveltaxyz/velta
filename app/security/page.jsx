import { Shell } from '../status/shell.jsx';
import '../status/shell.css';

export const metadata = {
  title: 'Velta security — The money layer for AI agents.',
  description: 'Security for Velta, the money layer for AI agents. Public top-up closed pending external audit; no money accepted. No fee, ever.',
};

export default function Security() {
  return (
    <Shell current="/security">
      <p className="eb">Velta security</p>
      <h1>The asset is <i>your key.</i></h1>
      <p className="lede">
        Velta accepts no money and holds no user money balance to drain: public top-up is closed.
        Velta has public Google accounts and Velta keys; what is worth stealing is a Velta key, and what is worth abusing is the free surface. A Velta vault contract is
        deployed (below) with public top-up closed pending external audit.
      </p>
      <div className="note">
        <b>No audit, and no reporting channel yet.</b> Velta has not been formally audited or penetration
        tested, there is no bug bounty, and there is no security contact address or disclosure inbox today. The public repository is linked in the footer. That is a gap, not a policy: this page will not
        invent an address nobody reads. Until one exists, please do not test against other people’s keys
        or data, and treat Velta as early software — use a capped, revocable key.
      </div>

      <h2>How the key is handled</h2>
      <ul>
        <li><b>Velta keys:</b> sign in with Google, create a Velta key in the console, and call free models with it. There is no bring-your-own-key path: Velta never asks for your OpenRouter key, seed phrase or private key.</li>
        <li><b>API:</b> your Velta key is read from the Authorization header and checked against your account, agents and limits before a call is made. Callers cannot choose an upstream address.</li>
        <li><b>Receipts and seals:</b> every call writes a receipt. Receipts are sealed by the hour: a Merkle root of each completed hour is anchored on Robinhood Chain (4663), listed on the <a href="/status">status page</a> with its transaction hash. Anyone can check one against the chain on <a href="/verify">/verify</a>. A seal pass runs after model calls and once a day on a schedule, so in a quiet stretch receipts are sealed within a day. Each day with sealed receipts also gets a <a href="/api/statements">daily statement</a> for Velta's ERC-8004 identity (agent #27215).</li>
        <li><b>Strict requests:</b> known fields only, text messages only, bounded message count and length, bounded output tokens, a 64 KiB body, a capped upstream response, and a timeout. Streaming is supported and settles the exact cost when the stream ends.</li>
      </ul>

      <h2>The read-only surface</h2>
      <ul>
        <li><b>Chain tools</b> talk to fixed public RPCs, and any other fixed public data service named in the <a href="/docs">docs</a>, through read methods written into the code — balances, blocks, fees, transactions and <code>eth_call</code> among them. You cannot supply an RPC address or a method name, and there is no signing, broadcast, debug or trace method to reach. Velta never asks for a seed phrase or private key.</li>
        <li><b>Web fetch</b> is the classic server-side request forgery risk, so it is guarded: public http(s) only, default ports, DNS pinned to the address that was checked, redirects revalidated and capped, size and time limits, text-like content, no cookies or credentials. Robots and sitemap discovery goes through the same guard, and DNS lookups go to one fixed Cloudflare endpoint rather than the server’s own resolver, so internal names are not answerable there. Guarded is not the same as proven.</li>
        <li><b>Rate limits</b> are per IP, in memory, per server instance. That is a floor against one client hammering an instance, not a distributed quota, and a determined abuser with many addresses gets more than the number in the docs.</li>
        <li><b>Catalog and prices</b> exclude missing, negative and sentinel pricing, and the API proxy fails closed on a stale catalog rather than resolve a model against old data. Browsing may still be served a stale copy: the catalog endpoint flags it and the status page shows it as degraded.</li>
        <li><b>MCP</b> without a key exposes read-only tools only. With a Velta key it also exposes account tools for that key and its direct sub-agents, under the same limits. Tool output, especially a fetched page, is untrusted data — an agent that treats it as instructions is the agent’s problem to solve, and a real one.</li>
      </ul>

      <h2>What is not stored</h2>
      <p className="mute">
        For public surfaces, no prompt, answer, conversation or tool-call history is stored
        in a Velta database. The free tier stores Google profile fields, hashed sessions and Velta
        keys, agents, limits, receipts with prompt hashes, and $0 ledger entries, not raw prompts or
        answers. Route previews are inspected in memory. Agent budgets and receipts live server-side on your account. The detail, including the hosting and
        font requests Velta does not control, is in the <a href="/privacy">privacy policy</a>.
      </p>

      <h2>What this does not protect you from</h2>
      <ul>
        <li><b>A compromised device or browser.</b> An extension, malware, or someone using your profile can read a remembered key and everything you type.</li>
        <li><b>A compromised or malicious server.</b> Velta servers see your prompts and key on each call. There is no enclave, attestation or end-to-end encryption here.</li>
        <li><b>The upstream.</b> OpenRouter and the model provider see your prompts. Their security and retention are theirs.</li>
        <li><b>Your own spending.</b> Anyone holding your Velta key can spend within its limits until you revoke it in the console.</li>
        <li><b>Impostors.</b> The only official Velta token is $VELTA, contract <code>0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504</code>; any other token using the name is not ours. There is no deposit address: the Velta vault contract address published on the security, vault and terms pages is for verification only while public top-up is closed, and there is no support inbox; the only official social account is @usevelta, linked in the footer. Anything asking you to deposit, connect a wallet, or hand over a key or seed phrase in Velta’s name is not Velta.</li>
        <li><b>Wrong data.</b> Public RPCs, DexScreener, Routescan, a DNS resolver’s cached view, a daily fiat reference rate and model answers can be stale or wrong, and a token name is only its issuer’s claim. Receipt seals anchor hourly Merkle roots on-chain; that proves a receipt existed in that hour, not that model output was correct.</li>
      </ul>

      <h2>The vault contract, while top-up is closed</h2>
      <ul>
        <li><b>Deployed, not open.</b> The Velta vault contract (<code>0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248</code>,
          Robinhood Chain 4663, USDG) is deployed with verified source and an operator test flow
          proven with the operator&apos;s own funds. Public top-up is closed pending external audit,
          the billing signer is not wired to this site, and no deposit is solicited. Internal review
          is not an external audit and is not claimed as one.</li>
        <li><b>Operator-custodial, bounded.</b> The billing operator key could pre-charge and settle
          holds with no on-chain proof of a call — but only against a user who first set an operator
          allowance from their own address (default 0, gross, never restored), and only up to a
          per-user daily cap of 2 USDG per UTC day at deployment (owner-changeable, hard maximum
          100 USDG). Holds expire after 1 hour and then can only be reclaimed to the user. The owner
          can flip the kill switch (blocks only new deposits and new holds), revoke the operator
          instantly, and withdraw only settled operator costs — never user balances. Withdrawals,
          allowance revocation and reclaiming expired holds are never blocked by the kill switch.</li>
        <li><b>Residual risks.</b> A compromised operator key is bounded by allowances and the daily
          cap, not eliminated. USDG&apos;s issuer can freeze or pause the underlying and USDG can
          depeg; the chain and its RPCs can halt or lie. USDG sent by plain transfer instead of the
          deposit function is stuck forever. None of this is insured.</li>
      </ul>

      <h2>Who holds which key</h2>
      <p className="mute">
        Read every line below yourself on <a href="/tools">/tools</a> with “EVM contract read” on
        Robinhood Chain: nothing here is asked of you on trust.
      </p>
      <ul>
        <li><b>Vault owner: a 2-of-3 Safe.</b> The vault&apos;s <code>owner()</code> is the Velta Safe{' '}
          <code>0xf128e7c11ac38a718b5f404803ae0f937824bc4d</code>. Its <code>getThreshold()</code> returns 2 and{' '}
          <code>getOwners()</code> returns three signers:{' '}
          <code>0xfdf16061358fa4b9098de253f2d7e73d08836e60</code>,{' '}
          <code>0x566c2ab1c6dc69c7d8416101bd8e3670cce98625</code> and{' '}
          <code>0x4e9ddcf5c40c35292aca2a380d0737d7d3da8f51</code>. Every owner action (rotating the
          operator, changing the daily cap within its hard maximum, the kill switch, withdrawing
          settled operator costs) needs two of the three to sign. The owner can never move user balances.</li>
        <li><b>Who holds the three signers today: the founder, all three.</b> So the 2-of-3 guards
          against one lost or stolen key, not against one person&apos;s decision. Moving signers to
          independent holders comes before public top-up opens, and that change will be on the{' '}
          <a href="/changelog">changelog</a> and visible on-chain through <code>getOwners()</code>.</li>
        <li><b>Vault operator: one hot key.</b> <code>0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6</code> would
          pre-charge and settle billing holds. It is a single key by design, bounded by each user&apos;s own
          allowance and the per-user daily cap, and the Safe can revoke it at once. It is not wired to
          this site while top-up is closed.</li>
        <li><b>Receipt seals: one hot key.</b> <code>0xfe40ee1de86f7066f75f5eff5dcea5ccfd636362</code> writes
          the hourly Merkle roots and the daily statements. It is meant to hold only gas money and has no
          power over any balance. Its history is not only seals: it also shows a $VELTA approval, a swap
          and a bridge transfer from before it was kept to sealing only, all visible on the explorer. A
          compromised seal key could write a false root for new receipts, never change an old one, which
          is why each seal is public and checkable: anyone can check a receipt on <a href="/verify">/verify</a>.</li>
        <li><b>Selectors, if you want to check by hand:</b> <code>owner()</code> 0x8da5cb5b,{' '}
          <code>getThreshold()</code> 0xe75235b8, <code>getOwners()</code> 0xa0e67e2b.</li>
      </ul>

      <h2>If you think your key leaked</h2>
      <p className="mute">
        Revoke it in the Velta console first — that stops further calls with it — then check your
        records and issue a new key with tight limits.
      </p>
    </Shell>
  );
}

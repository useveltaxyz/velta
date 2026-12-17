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
        Velta has public Google accounts and Velta keys; what is worth stealing is a Velta key or
        your OpenRouter key, and what is worth abusing is the free surface. A Velta vault contract is
        deployed (below) with public top-up closed pending external audit.
      </p>
      <div className="note">
        <b>No audit, and no reporting channel yet.</b> Velta has not been formally audited or penetration
        tested, there is no bug bounty, and there is no security contact address, disclosure inbox or
        public repository to report a problem to today. That is a gap, not a policy: this page will not
        invent an address nobody reads. Until one exists, please do not test against other people’s keys
        or data, and treat Velta as early software — use a capped, revocable key.
      </div>

      <h2>How the key is handled</h2>
      <ul>
        <li><b>Browser chat:</b> the key goes from your browser straight to OpenRouter and is never sent to a Velta server by that page. It lives in page memory unless you opt in to localStorage, which anyone with that browser profile could read.</li>
        <li><b>API proxy:</b> the key is read from the Authorization header, held for one request, sent once to a fixed OpenRouter address and dropped. Callers cannot choose an upstream, redirects are refused, and fields that could redirect a request are rejected outright. Only keys shaped like OpenRouter keys are forwarded, so an unrelated credential pasted by mistake is refused here instead of passed on.</li>
        <li><b>Not stored, not logged, not echoed:</b> that path has no logging of its own and no database write, the key never goes in a URL or body, an upstream error body is buffered by the shared size-capped fetch helper and then discarded without being parsed or echoed — only the HTTP status is reported — error messages never copy values out of your request, the exact key string is scrubbed from a successful response in case a model repeats it, and responses are no-store.</li>
        <li><b>Strict requests:</b> known fields only, text messages only, bounded message count and length, bounded output tokens, a 64 KiB body, a capped upstream response, and a timeout. Streaming is refused.</li>
      </ul>

      <h2>The read-only surface</h2>
      <ul>
        <li><b>Chain tools</b> talk to fixed public RPCs, and any other fixed public data service named in the <a href="/docs">docs</a>, through read methods written into the code — balances, blocks, fees, transactions and <code>eth_call</code> among them. You cannot supply an RPC address or a method name, and there is no signing, broadcast, debug or trace method to reach. Velta never asks for a seed phrase or private key.</li>
        <li><b>Web fetch</b> is the classic server-side request forgery risk, so it is guarded: public http(s) only, default ports, DNS pinned to the address that was checked, redirects revalidated and capped, size and time limits, text-like content, no cookies or credentials. Robots and sitemap discovery goes through the same guard, and DNS lookups go to one fixed Cloudflare endpoint rather than the server’s own resolver, so internal names are not answerable there. Guarded is not the same as proven.</li>
        <li><b>Rate limits</b> are per IP, in memory, per server instance. That is a floor against one client hammering an instance, not a distributed quota, and a determined abuser with many addresses gets more than the number in the docs.</li>
        <li><b>Catalog and prices</b> exclude missing, negative and sentinel pricing, and the API proxy fails closed on a stale catalog rather than resolve a model against old data. Browsing may still be served a stale copy: the catalog endpoint flags it and the status page shows it as degraded, though the chat page does not surface that flag today.</li>
        <li><b>MCP</b> exposes the same read-only tools with the same limits and does not read or use a key, so an agent pointed at it cannot spend anything through it. Tool output, especially a fetched page, is untrusted data — an agent that treats it as instructions is the agent’s problem to solve, and a real one.</li>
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
        <li><b>A compromised or malicious server.</b> The API proxy sees your key for one request. Stateless code is a design claim you are being asked to trust, not something you can verify from outside, and there is no enclave, attestation or end-to-end encryption here. The browser chat avoids that hop; calling OpenRouter directly avoids Velta entirely.</li>
        <li><b>The upstream.</b> OpenRouter and the model provider see your prompts. Their security and retention are theirs.</li>
        <li><b>Your own spending.</b> Browser-local budgets do not bind another browser, your code, or anyone holding the key. The cap that matters is on the key at OpenRouter.</li>
        <li><b>Impostors.</b> There is no Velta token and no deposit address: the Velta vault contract address published on the vault and terms pages is for verification only while public top-up is closed, and no support inbox or social account has been published here. Anything asking you to deposit, connect a wallet, or hand over a key or seed phrase in Velta’s name is not Velta.</li>
        <li><b>Wrong data.</b> Public RPCs, DexScreener, Routescan, a DNS resolver’s cached view, a daily fiat reference rate and model answers can be stale or wrong, and a token name is only its issuer’s claim. Nothing here is verified on-chain by Velta, and no receipt is anchored anywhere.</li>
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

      <h2>If you think your key leaked</h2>
      <p className="mute">
        Revoke it at OpenRouter first — that is the only step that stops the spending — then check your
        OpenRouter activity, clear the key from the chat page or clear site data, and issue a new capped
        key. Velta cannot revoke it, see what it was used for, or refund it.
      </p>
    </Shell>
  );
}

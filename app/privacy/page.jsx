import { Shell } from '../status/shell.jsx';
import '../status/shell.css';

export const metadata = {
  title: 'Velta Privacy Policy — The money layer for AI agents.',
  description: 'Privacy for Velta, the money layer for AI agents. Public free tier live; top-ups closed and no funds accepted.',
};

export default function Privacy() {
  return (
    <Shell current="/privacy">
      <p className="eb">Velta privacy</p>
      <h1>Privacy <i>Policy.</i></h1>
      <div className="note">
        Effective December 17, 2026. This policy explains what data Velta, operated by Velta,
        collects, why, who processes it, and the controls you have.
        <b> No money is accepted</b> and no payment details are collected: there is no top-up,
        purchase or payment path open to the public. Questions go through the
        {' '}<a href="/support">support page</a>.
      </div>

      <h2>The short version</h2>
      <p className="mute">
        If you sign in, Velta stores your Google profile email, name and picture, hashed session
        and Velta-key records, agents and limits, and receipt metadata including a prompt hash,
        model, token counts and $0 cost. Velta does not store raw prompts or answers, a password,
        or payment details. Prompts go to OpenRouter and the model provider behind the model, under
        their policies — “Velta does not store the raw prompt” is not the same as “nobody sees it”.
        Your data is not sold, and there is no advertising profile.
      </p>

      <h2>Data we collect</h2>
      <ul>
        <li><b>Account:</b> Google profile email, name and picture, received when you sign in with Google.</li>
        <li><b>Keys and agents:</b> hashed Velta-key records, agent names, budgets and limits you set.</li>
        <li><b>Usage:</b> receipt and ledger metadata — model, token counts, cost, timestamps and a prompt hash. Not the raw prompt or answer.</li>
        <li><b>Technical:</b> IP address for rate limiting, and request metadata processed by our hosting provider to serve and protect the site.</li>
      </ul>

      <h2>Who processes it</h2>
      <ul>
        <li><b>Google</b> provides sign-in, and Google Fonts requests reach Google when a page renders.</li>
        <li><b>Vercel</b> hosts the site and processes request metadata and platform logs under its own terms.</li>
        <li><b>Neon</b> hosts the database holding account, key-hash, agent, receipt and ledger records.</li>
        <li><b>OpenRouter and the model provider</b> behind a model receive your prompts and answers for free-tier calls, under their own policies.</li>
        <li><b>Tool services:</b> read-only tools send their arguments to the fixed public services named in the <a href="/docs">docs</a> — for example a chain address to a public RPC, a hostname to Cloudflare DNS over HTTPS, or a token address to DexScreener.</li>
      </ul>

      <h2>Cookies</h2>
      <p className="mute">
        Velta sets session and sign-in cookies for the free tier so you stay signed in. There are
        no analytics, advertising or tracking cookies, and no tracking scripts.
      </p>

      <h2>Retention</h2>
      <p className="mute">
        Account, key, agent and receipt records are kept while your account exists and deleted when
        the account is removed. Rate-limit buckets live in server memory only and are not written
        to a database. Hosting platform logs are kept under the platform&apos;s own retention.
        On-chain data is public and permanent; Velta cannot delete or anonymise chain history.
      </p>

      <h2>The vault and public chain data</h2>
      <p className="mute">
        The Velta vault (<code>0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248</code> on Robinhood Chain,
        chain 4663) is deployed with public top-up closed pending external audit, so this site
        collects no deposit and asks for no wallet signature. Looking up an address on the vault
        page reads public contract state and events from a public RPC. Anything that happens
        on-chain is public, permanent and linkable to the address that did it. Settlement events
        carry hashes, not raw prompt text; a hash of a short or guessable prompt can still be
        brute-forced, so treat on-chain hashes as public data. No wallet address is required for
        the free tier, and Velta never asks for a seed phrase or private key.
      </p>

      <h2>What we do not collect</h2>
      <p className="mute">
        No password, card, bank detail, seed phrase or private key. No funds are held, so there is
        no money balance or payment history. Nothing about your usage is written on-chain.
      </p>

      <h2>Your rights and controls</h2>
      <ul>
        <li>Revoke your Velta keys in the account console at any time.</li>
        <li>Ask through the <a href="/support">support page</a> for access to, correction of, or deletion of your account data, and Velta will act on verified requests.</li>
        <li>Do not put secrets or other people&apos;s personal data in a prompt. Once it is at a model provider, Velta cannot take it back.</li>
      </ul>

      <h2>Security</h2>
      <p className="mute">
        Keys and sessions are stored hashed, errors are converted to plain coded messages so request
        detail is not logged or echoed, and the threat model is described on the
        {' '}<a href="/security">security page</a>.
      </p>

      <h2>Changes</h2>
      <p className="mute">
        Velta may update this policy as the product changes. The effective date above will change
        with it. Material changes will be published on this page before they take effect.
      </p>
    </Shell>
  );
}

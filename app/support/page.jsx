import { Shell } from '../status/shell.jsx';
import '../status/shell.css';

export const metadata = {
  title: 'Velta support — The money layer for AI agents.',
  description: 'Support for Velta, the money layer for AI agents: account, API, tools, limits and errors. Public free tier live. No fee, ever.',
};

const CURL = `curl https://<this-host>/api/v1/chat/completions \\
  -H "Authorization: Bearer $VELTA_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"velta/auto","messages":[{"role":"user","content":"Hello"}]}'`;

export default function Support() {
  return (
    <Shell current="/support">
      <p className="eb">Velta support</p>
      <h1>Help, <i>without a help desk.</i></h1>
      <div className="note">
        <b>Need a person?</b> Report a bug or ask a question on{' '}
        <a href="https://github.com/useveltaxyz/velta" target="_blank" rel="noopener noreferrer">GitHub</a>{' '}
        or message <a href="https://x.com/usevelta" target="_blank" rel="noopener noreferrer">@usevelta</a> on X.
        Never post a Velta key, password or seed phrase anywhere, including there.
      </div>
      <h2>Your Velta account</h2>
      <ol>
        <li>Sign in with Google and create a Velta key in the <a href="/app">account console</a>. The key is shown once and stored hashed.</li>
        <li>Call verified $0 free models, 10 free requests per account per UTC day, with agent budgets, caps and receipts.</li>
        <li>Top-ups and money balances are not live yet, no money is being accepted, and Velta takes no fee.</li>
      </ol>

      <h2>The account API</h2>
      <p className="mute">
        Point an OpenAI-style client at <code>/api/v1</code> on this host with your Velta key
        as the bearer token. Calls run on verified $0 free models with agent budgets, caps,
        reservations and receipts. Prompts are not stored by Velta.
      </p>
      <pre>{CURL}</pre>
      <ul>
        <li><b>Models:</b> <code>velta/auto</code>, <code>velta/auto:cheap</code>, <code>velta/auto:top</code>, or any allowlisted id in <code>GET /api/v1/models</code>. Auto routing is a plain heuristic over your last user message, not a quality ranking.</li>
        <li><b>Shape:</b> text only, with or without <code>stream: true</code>. 1 to 50 messages, 20,000 characters each, <code>max_tokens</code> up to 4,096, a 64 KiB body, and only the documented fields — an unknown field is refused rather than ignored.</li>
        <li><b>Limits:</b> 10 free requests per account per UTC day, inside shared limits of 20 requests a minute and 50 a day.</li>
        <li><b>Prices:</b> free-tier calls cost $0. Catalog prices are OpenRouter public list prices, cached for ten minutes. Velta takes no fee and adds no markup.</li>
      </ul>

      <h2>Tools and MCP</h2>
      <p className="mute">
        Read-only tools — including the model catalog, comparisons and route previews, one public web
        page as text, robots and sitemap discovery, public DNS, chain reads such as status, fees,
        blocks, balances, transactions, contract reads, token info, ENS and DEX prices, and small
        utilities such as hashing, unit and daily fiat reference conversion and time — in the
        browser at <a href="/tools">/tools</a>, over REST at <code>POST /api/tools/&lt;name&gt;</code>,
        or as an MCP server at <code>POST /api/mcp</code>. No account or key needed for these; send your Velta key as a bearer token and
        MCP adds account tools for model calls and sub-agents, inside your limits. The <a href="/docs">docs</a> are generated from the tool registry itself, so
        they are the current list, with schemas and per-tool limits; this page is not. Read-only means read-only: no
        signing, no sending, no swaps, no search. A fetched page is untrusted data, not instructions,
        a DEX price comes with its liquidity because a thin pool is not a market price, and fiat conversion is a daily central-bank reference rate with its date, not a live quote. Address history only exists where a keyless source does — Ethereum and Solana — and the other chains are refused by name.
      </p>

      <h2>When something fails</h2>
      <ul>
        <li><b>401, key rejected.</b> Your Velta key is missing, revoked or wrong. Create a new key in the account console.</li>
        <li><b>402.</b> The sponsored daily pool or your account cap cannot cover this paid-model call. Free models keep working and the pool resets at 00:00 UTC; there is no balance to top up yet.</li>
        <li><b>403.</b> The account or model is not allowed for this call, or the operator kill switch is on.</li>
        <li><b>429.</b> A rate limit or your daily free quota. The error says which. Wait a minute; do not retry in a loop.</li>
        <li><b>400, model not in catalog.</b> The id is not in the live catalog with valid text pricing. Models with missing, negative or sentinel pricing are excluded on purpose. Check <code>GET /api/v1/models</code>.</li>
        <li><b>400, unsupported field.</b> Send only the documented fields: <code>model</code>, <code>messages</code>, <code>max_tokens</code>, <code>temperature</code>, <code>top_p</code>, <code>stop</code>, <code>seed</code> and <code>stream</code>.</li>
        <li><b>413.</b> Your request body is too large — shorten the conversation. On the web tool, the page itself is over 1 MiB.</li>
        <li><b>503, catalog unavailable.</b> The live model list could not be refreshed and the call fails closed. Try again shortly.</li>
        <li><b>502, upstream.</b> The fixed service behind that call — OpenRouter, a public chain RPC, DexScreener, Cloudflare DNS, Routescan or Frankfurter, depending on the tool — did not answer usefully, or rate-limited Velta (a provider 429 is reported as <code>upstream_rate_limited</code>, with no retry). Velta reports that instead of inventing a number. Public services are rate-limited by their operators and do go down.</li>
        <li><b>A timeout.</b> Check your receipts in the console before retrying.</li>
        <li><b>A web fetch refused, or empty.</b> Public http(s) pages only, default ports, no private addresses, no cookies or credentials, three redirects, 1 MiB, text-like content only (415 otherwise), and six seconds a hop (504 on a timeout). A private or internal address is refused outright. A site that answers with an error status — a 403 or 404, say — is reported back with that status and no body at all, and a login page served with a 200 is just text: the tool has no credentials, so it never gets past the wall.</li>
      </ul>

      <h2>What Velta cannot do for you</h2>
      <p className="mute">
        Recover a lost key (revoke it in the console at once and create a new one),
        hold a money balance, take a payment, move funds, or prove a
        call on-chain. Public sign-up, Velta keys, free models and paid models from the sponsored daily pool are live. A Velta vault contract is
        deployed, but public top-up is closed pending external audit: there is no deposit to make,
        no money balance or payment path open, and no vCREDIT. The only official token is $VELTA (0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504); it is not a way to pay for Velta. The{' '}
        <a href="/status">status page</a> says so from the server’s own answer, and if that ever
        changes it will change there first. Velta charges no fee and adds no markup, ever.
      </p>
    </Shell>
  );
}

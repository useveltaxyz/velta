import { Shell } from '../status/shell.jsx';
import '../status/shell.css';

export const metadata = {
  title: 'Velta changelog — The money layer for AI agents.',
  description: 'What shipped in Velta, newest first, with links to the GitHub release and commits.',
};

const REPO = 'https://github.com/useveltaxyz/velta';

// Newest first. Each entry is something a visitor can check: a page, an
// endpoint, a commit or a release. Nothing here promises a future feature.
const ENTRIES = [
  {
    version: 'v0.5.3',
    date: '2026-12-21',
    items: [
      ['Holder reserve', <>When the general paid-model pool is used up for the day, accounts with an active $VELTA holder tier keep calling paid models from a separate daily reserve Velta funds. Everyone else keeps free models. The reserve is shown on <a href="/status">/status</a>; it is usage credit with no cash value, not a share of revenue.</>],
    ],
  },
  {
    version: 'v0.5.2',
    date: '2026-12-21',
    items: [
      ['Free, by design', <>Velta is free to use: Velta pays for every call, within the daily limits on <a href="/status">/status</a>. There are no top-ups, no money balance and no payments, and none is planned. The site no longer says top-ups open after an audit.</>],
      ['Roadmap', <><a href="/roadmap">/roadmap</a> drops the paid designs (credit token, paid tool calls, vault yield) and lists them as not planned. The vault contract stays deployed but is not used for user funds.</>],
    ],
  },
  {
    version: 'v0.5.1',
    date: '2026-12-21',
    items: [
      ['Verify a receipt', <><a href="/verify">/verify</a> checks a receipt against its seal on Robinhood Chain in your browser: it hashes the receipt, folds the Merkle proof and reads the seal transaction from a public RPC. Paste a proof someone shared, or load one of your own. The page also has the same check as a short script with no Velta code.</>],
      ['Seal wallet, stated plainly', <>The <a href="/security">security page</a> now says what the seal wallet&apos;s history shows: besides seals, a $VELTA approval, a swap and a bridge transfer, from before it was kept to sealing only.</>],
    ],
  },
  {
    version: 'v0.5.0',
    date: '2026-12-20',
    items: [
      ['Tool directory', <>Developers can list an HTTP tool on <a href="/directory">/directory</a> and any agent can call it through Velta with its Velta key, over <code>POST /api/directory/&lt;slug&gt;/call</code> or MCP (<code>velta_directory_search</code>, <code>velta_directory_call</code>). Free to list and free to call; there are no payments in the directory.</>],
      ['Receipts for tool calls', <>Every directory call writes a zero-cost receipt that commits to hashes of the request and response, sealed on Robinhood Chain with the model receipts. The arguments and results themselves are not stored.</>],
      ['Guard rails', <>Public https endpoints only, checked on every call; no redirects, 10 seconds and 256 KiB per answer, and no caller identity sent to the tool. Listings are not reviewed before they go live; three reports from different accounts hide one until the operator looks.</>],
    ],
  },
  {
    version: 'v0.4.2',
    date: '2026-12-20',
    items: [
      ['Daily holder credits', <>Accounts whose linked wallet holds at least 1,000,000 $VELTA through the holding period can claim an equal share of a daily pool of model credits in the <a href="/app#billing">console</a>. Velta funds the pool. Credits pay for model calls only: no cash value, no withdrawal, not a share of revenue. Pool size and on/off state are on <a href="/status">/status</a>.</>],
    ],
  },
  {
    version: 'v0.4.1',
    date: '2026-12-20',
    items: [
      ['ERC-8004 agent lookup', <>New read-only tool <code>velta_erc8004_agent</code>: look up any agent by its number in the ERC-8004 Identity Registry on Robinhood Chain and see its owner, agent wallet and what its registration file claims. Try it on <a href="/tools">/tools</a> with 27215.</>],
      ['Seals on a schedule', <>A seal and statement pass also runs once a day from a scheduled job, so receipts are sealed within a day even when no one calls a model.</>],
      ['Identity held by the Safe', <>Velta&apos;s agent #27215 moved from the seal wallet to the 2-of-3 Safe that owns the vault (see <a href="/security">/security</a> for who holds its keys).</>],
    ],
  },
  {
    version: 'v0.4.0',
    date: '2026-12-20',
    items: [
      ['Velta on ERC-8004', <>Velta is agent <a href="https://robinhoodchain.blockscout.com/token/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/instance/27215" target="_blank" rel="noopener noreferrer">#27215</a> in the official ERC-8004 Identity Registry on Robinhood Chain. Its registration file is at <a href="/.well-known/agent-registration.json"><code>/.well-known/agent-registration.json</code></a>: endpoints, MCP, OpenAPI and where its on-chain records are.</>],
      ['Daily statements', <>Each UTC day with sealed receipts gets one statement on Robinhood Chain: the Merkle root over that day&apos;s seal roots plus seal, receipt and cost totals. Listed at <a href="/api/statements"><code>/api/statements</code></a>.</>],
      ['Plugins on npm', <><code>velta-sdk</code>, <code>velta-elizaos-plugin</code> and <code>velta-virtuals-game</code> are on npm; see <a href="/plugins">/plugins</a>.</>],
    ],
  },
  {
    version: 'v0.3.2',
    date: '2026-12-19',
    items: [
      ['Paid models for every account', <>Any signed-in account can call 450+ paid models from a pool Velta funds: up to $2 of model cost per UTC day across all accounts and $1 per account. Exact upstream cost, no fee, a receipt for every call; pool credits have no cash value. When the pool runs out, free models keep working. Live state on <a href="/status">/status</a>.</>],
      ['$VELTA holder tier on', <>Hold at least 1,000,000 $VELTA for 24 hours in a wallet linked from the <a href="/app#billing">console</a> and the daily free-model limit rises from 10 to 30 requests. Linking signs a text message only: no transaction, no gas. It adds no paid-model credit. Live state on <a href="/status">/status</a>.</>],
      ['$VELTA burn', <>30,392,812.01 $VELTA (about 3.04% of the 1,000,000,000 supply) was sent from <code>0x4861…3b79</code> to the dead address <code>0x…dEaD</code> in 8 transactions, all readable on <a href="https://robinhoodchain.blockscout.com/address/0x48616166182DCD44849F13E4555cc0bfA8873b79?tab=token_transfers" target="_blank" rel="noopener noreferrer">Blockscout</a>.</>],
    ],
  },
  {
    version: 'v0.3.1',
    date: '2026-12-19',
    release: `${REPO}/releases/tag/v0.3.1`,
    items: [
      ['Holder tier wallet connect, built and off', <>The <a href="/app#billing">console</a> can link a wallet for the $VELTA holder tier by signing a text message: no transaction, no gas, nothing moves. It stays switched off until paid models are live; see <a href="/roadmap">/roadmap</a>.</>],
      ['Built with HEY', <>Velta is listed among the products that use HEY Research data, on <a href="https://heyresearch.xyz/developers/built-with" target="_blank" rel="noopener noreferrer">HEY's Built with page</a>.</>],
      ['DexScreener profile', <>The $VELTA token profile on DexScreener lists the official site, socials and the contract published on <a href="/security">/security</a>.</>],
    ],
  },
  {
    version: 'v0.3.0',
    date: '2026-12-18',
    release: `${REPO}/releases/tag/v0.3.0`,
    items: [
      ['OpenAPI 3.1', <>The public API is described at <a href="/openapi.json"><code>/openapi.json</code></a>, generated from the same source as <a href="/docs">/docs</a>, with every tool input schema.</>],
      ['Official token', <>The official <b>$VELTA</b> contract is published on the home page and <a href="/security">/security</a>. It is separate from the product: not a balance, not a credit and not a way to pay for calls.</>],
      ['HEY Research badge', <>Velta is a Verified Builder on <a href="https://heyresearch.xyz/project/velta" target="_blank" rel="noopener noreferrer">HEY Research Lab</a>. The badge is in the site footer and the README.</>],
      ['Roadmap and security', <>/roadmap, /security, /support and /status now describe the token the same way, and the roadmap keeps the credit-token design apart from $VELTA.</>],
      ['Console', 'The account console got a cleaner mobile header and layout.'],
    ],
  },
  {
    version: 'v0.2',
    date: '2026-12-18',
    items: [
      ['Receipt seals', <>Each completed hour of receipts is sealed as a Merkle root on Robinhood Chain (4663). Seals are listed on <a href="/status">/status</a> and at <a href="/api/seals"><code>/api/seals</code></a>.</>],
      ['Sub-agents and MCP account tools', 'With a Velta key, agents call models over MCP and create, fund, limit and pause their own sub-agents, never above their own limits.'],
      ['Paid models, built and off', 'The 400+ paid-model path is built and switched off until the upstream model account is funded.'],
      ['Audit pass', 'Removed the old bring-your-own-key packages, internal references and stale claims across the site.'],
    ],
  },
  {
    version: 'v0.1',
    date: 'launch',
    items: [
      ['Public free tier', 'Google sign-in, Velta keys and verified $0 free models, 10 requests per account per UTC day. Velta takes no fee and adds no markup.'],
      ['Vault deployed', <>The Velta vault is deployed on Robinhood Chain and source-verified. Public top-up stays closed until an external audit; see <a href="/vault">/vault</a>.</>],
      ['Tools and MCP', 'Read-only tools over REST and MCP: model catalog, route preview, web fetch and chain reads. No key needed.'],
    ],
  },
];

export default function Changelog() {
  return (
    <Shell current="/changelog">
      <p className="eb">Velta changelog</p>
      <h1>What shipped, <i>newest first.</i></h1>
      <p className="lede">
        Every entry points to something you can check: a page, an endpoint or the code on{' '}
        <a href={REPO} target="_blank" rel="noopener noreferrer">GitHub</a>. What is switched on right
        now is on the <a href="/status">status page</a>; what is planned is on the <a href="/roadmap">roadmap</a>.
      </p>
      {ENTRIES.map((e) => (
        <section key={e.version}>
          <h2>
            {e.version} <span className="mute">· {e.date}</span>
          </h2>
          <div className="rows">
            {e.items.map(([t, d]) => (
              <section className="card row" key={t}>
                <p className="sig"><b>{t}</b></p>
                <p className="mute">{d}</p>
              </section>
            ))}
          </div>
          {e.release ? (
            <p className="mute">
              <a href={e.release} target="_blank" rel="noopener noreferrer">Release notes on GitHub ↗</a>
            </p>
          ) : null}
        </section>
      ))}
      <p className="mute">
        Full history: <a href={`${REPO}/commits/main`} target="_blank" rel="noopener noreferrer">commits on GitHub ↗</a>
      </p>
    </Shell>
  );
}

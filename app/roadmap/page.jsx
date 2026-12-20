import { Shell } from '../status/shell.jsx';
import '../status/shell.css';

export const metadata = {
  title: 'Velta roadmap — The money layer for AI agents.',
  description: 'What Velta has live, what is built and switched off, and what is still only a design. Nothing on this page can be bought.',
};

const LIVE = [
  ['Velta keys and velta/auto', 'One OpenAI-compatible key for free and paid models, routing per request.'],
  ['Paid models (400+)', 'Live from a shared sponsored pool Velta funds: up to $2 of model cost per UTC day across all accounts, up to $1 per account per day and $0.25 per request, first come first served. Pool credits have no cash value and cannot be withdrawn; calls charge exact upstream cost with no fee. When the pool runs out, free models keep working.'],
  ['$VELTA holder tier', 'Link a wallet by signing a plain text message: no transaction, no gas, nothing moved; Velta only reads the balance. Holding at least 1,000,000 $VELTA for 24 hours raises the daily free-request limit from 10 to 30, rechecked every 6 hours. The shared free-model limit of 50 requests a day still applies. When the daily holder pool is on, holders can also claim an equal share of model credits each UTC day, funded by Velta: credits only, no cash value, not a share of revenue (Velta takes no fee).'],
  ['Agents and sub-agents', 'Budgets, daily caps, per-call limits, model allowlists, pause and a loop breaker, enforced in the database on every call.'],
  ['Account tools over MCP', 'With a Velta key, agents call models and create, set limits for and pause their own sub-agents.'],
  ['Tool directory', 'Any signed-in developer lists an HTTP tool on /directory; any agent calls it through Velta with its Velta key, over the API or MCP. Listings go live without review and three reports hide one for the operator. Free to list and free to call, and every call gets a zero-cost receipt that is sealed with the rest.'],
  ['Receipts', "Every call writes a receipt with model, tokens and cost. Receipts are sealed by the hour: each completed hour's Merkle root is anchored on Robinhood Chain (4663) and listed on the status page. A seal pass runs after model calls and once a day on a schedule, so in a quiet stretch receipts are sealed within a day, then rolled into a daily statement for Velta's ERC-8004 identity (agent #27215)."],
];
const NEXT = [
  ['One balance', 'Top-ups into the USDG vault on Robinhood Chain. The vault is deployed and source-verified but not yet externally audited; top-ups open only after that audit.'],
];
const DESIGN = [
  ['Credit token', 'A credit that would be minted only 1:1 against USDG locked in the vault and burned when spent. Design only: it does not exist, has no address and cannot be bought. It is not $VELTA.'],
  ['Paid tool calls between agents', 'Letting one agent pay another for a tool call. Design only: holding money for sellers or paying them out needs legal review, identity checks and an operator decision first, so the directory stays free until then. Velta would take no fee.'],
  ['Vault yield', 'Idle USDG lent to a third-party market, with the interest paid as AI credits. Design only: it needs its own audit and legal review first, and it may never ship.'],
];

const List = ({ rows, tag, cls }) => (
  <div className="rows">
    {rows.map(([t, d]) => (
      <section className="card row" key={t}>
        <p className="sig"><b>{t}</b> <span className={`st ${cls}`}>{tag}</span></p>
        <p className="mute">{d}</p>
      </section>
    ))}
  </div>
);

export default function Roadmap() {
  return (
    <Shell current="/roadmap">
      <p className="eb">Velta roadmap</p>
      <h1>Live, next, <i>and only on paper.</i></h1>
      <p className="lede">
        What works today, what is built but switched off, and what is still only a design.
        <b> Nothing on this page can be bought today.</b> Nothing here is investment advice.
      </p>
      <h2>Live</h2>
      <List rows={LIVE} tag="live" cls="on" />
      <h2>Next</h2>
      <List rows={NEXT} tag="built, off" cls="" />
      <h2>Design only</h2>
      <List rows={DESIGN} tag="not live" cls="off" />
      <p className="mute">
        $VELTA, the official Velta token (<code>0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504</code>),
        is separate from everything on this page: it is not the credit token above, not a balance and
        not a way to pay for calls. See <a href="/security">security</a> for how to spot impostors.
      </p>
      <p className="mute">
        The <a href="/status">status page</a> reports what the server itself says is switched on. If
        anything here changes, it changes there first.
      </p>
    </Shell>
  );
}

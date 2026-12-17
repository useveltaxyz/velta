import { Shell } from '../status/shell.jsx';
import '../status/shell.css';

export const metadata = {
  title: 'Velta Terms of Service — The money layer for AI agents.',
  description: 'Terms for Velta, the money layer for AI agents. Public free tier live, public top-up closed pending external audit. No fee, ever.',
};

export default function Terms() {
  return (
    <Shell current="/terms">
      <p className="eb">Velta terms</p>
      <h1>Terms of <i>Service.</i></h1>
      <div className="note">
        Effective December 17, 2026. These terms govern your use of Velta, operated by Velta.
        By using the site, the console, the API, the tools or the vault page, you agree to them.
        <b> No money is accepted today:</b> there is no top-up, deposit, purchase or payment path
        open to the public, and anyone asking you to send money in Velta&apos;s name is not Velta.
        Questions about these terms go through the <a href="/support">support page</a>.
      </div>

      <h2>1. What Velta is</h2>
      <p className="mute">
        Velta provides a public free tier — sign in with Google, get Velta API keys, agents and
        limits, and call verified $0 free models with receipts — and read-only tools in the
        browser, over REST and over MCP. The <a href="/docs">docs</a> are the current list of
        tools, and the <a href="/status">status page</a> shows what is live.
        Velta charges no fee and adds no markup, now or later. That is a standing policy, not a promotion.
      </p>
      <p className="mute">
        Free-tier limits: up to 5 Velta keys per account and 10 free requests per account per
        UTC day, inside shared limits of 20 requests a minute and 50 a day across the free tier.
        Only verified $0 free models are callable on a Velta key; a paid model is refused, not billed.
        Free credits and receipts have no cash value, are not transferable, and cannot be cashed out.
        Velta may pause model calls for everyone, for example during an upstream incident or abuse;
        pausing stops new calls and creates no charge.
      </p>
      <p className="mute">
        Velta is not a bank, exchange, broker, custodian, wallet, payment service or investment
        product. There is no money balance, no card or crypto payment path open to the public, no
        token issued by Velta, and no yield, return or reward of any kind.
      </p>

      <h2>2. The Velta vault</h2>
      <p className="mute">
        The Velta vault contract (<code>0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248</code> on
        Robinhood Chain, chain 4663) is deployed and its source is verified.
        <b> Public top-up is closed pending external audit.</b> No deposit is solicited or accepted
        through this site, and the address is published for verification only — it is not a deposit
        instruction. Do not send funds to it.
      </p>
      <ul>
        <li><b>Balances.</b> A vault balance is a ledger entry inside the contract, denominated in
          USDG. It is not a token, not transferable, not a bank deposit, and earns no interest or
          return. There is no Velta fee on deposit, withdrawal or settlement.</li>
        <li><b>Operator charges are bounded by you.</b> The billing operator cannot charge you until
          you set an operator allowance from your own address; the default is 0. Each hold counts
          gross against that allowance and is never restored by settlement, refund or reclaim, and
          a per-user daily cap (2 USDG per UTC day at deployment, changeable by the owner up to a
          hard maximum of 100 USDG) limits gross holds per day. You can revoke your allowance at any
          time to stop future holds. A hold already taken can settle until it expires 1 hour after
          it was taken; after that it can only be reclaimed back to you, by anyone.</li>
        <li><b>Owner powers.</b> The contract owner can flip the kill switch, change the daily cap
          within its hard maximum, propose a successor owner or operator, revoke the operator, and
          withdraw settled call costs up to the settled amount. The owner cannot touch user balances
          or open holds. There is no proxy and no upgrade path.</li>
        <li><b>Withdrawals stay open.</b> The kill switch blocks only new deposits and new holds.
          Settlement, refunds, reclaiming expired holds, allowance changes and withdrawals are
          never blocked by it. Withdrawing still needs a working chain, an RPC you can reach, and
          gas in your own wallet. USDG sent by plain transfer instead of through the deposit
          function cannot be recovered or credited.</li>
        <li><b>USDG and chain risk.</b> USDG is issued by a third party, not Velta. Its issuer can
          freeze, pause or blacklist addresses and its value can depeg. Robinhood Chain can halt,
          reorganise, censor or change its rules. Velta cannot fix any of that.</li>
        <li><b>Audit status.</b> The contract has had internal review and operator test flows. It
          has not been externally audited, which is why public top-up stays closed.</li>
      </ul>

      <h2>3. Your Velta key</h2>
      <ul>
        <li>Your Velta key is shown once and stored hashed. Keep it safe and revoke it at once if you think it leaked.</li>
        <li>Only use a key from your own account, and do not share it.</li>
        <li>You are responsible for activity under your key.</li>
      </ul>

      <h2>4. Model output and data</h2>
      <p className="mute">
        Answers come from third-party models reached through OpenRouter. They can be wrong or out
        of date, and Velta does not review them. Nothing here is financial, legal, medical, tax or
        other professional advice. Catalog prices are OpenRouter&apos;s public list prices, cached
        briefly; free-tier calls cost $0. Chain and tool data come from public services named in
        the docs — check anything that matters against the source before acting on it.
      </p>

      <h2>5. Acceptable use</h2>
      <p className="mute">Do not use Velta to:</p>
      <ul>
        <li>break the law, or the terms of OpenRouter, model providers, or any service you reach through the tools;</li>
        <li>evade rate limits, key restrictions, model restrictions or the web-fetch guard;</li>
        <li>hammer, scan or scrape at volume, or degrade Velta or the services behind it;</li>
        <li>send other people&apos;s personal data or credentials to a model you have no right to send it to;</li>
        <li>pass Velta off as audited, licensed, insured or endorsed, or sell access to it as your own product;</li>
        <li>present any address as a Velta deposit address while public top-up is closed, or collect funds in Velta&apos;s name.</li>
      </ul>
      <p className="mute">
        Rate limits apply, and access can be limited or switched off to protect the service or the
        third parties behind it.
      </p>

      <h2>6. Availability</h2>
      <p className="mute">
        Velta is provided as is, with no service-level agreement, no uptime commitment, and no
        warranty that a model, price, tool or endpoint will remain available. Endpoints, limits and
        models can change or be removed at any time.
      </p>

      <h2>7. Liability</h2>
      <p className="mute">
        You are responsible for your key, your prompts, and what you do with model output and tool
        data. To the extent the law allows, Velta is not liable for upstream charges, wrong model
        answers, stale prices, third-party outages, or decisions made on data shown here. Nothing
        in these terms excludes liability that cannot lawfully be excluded, or consumer rights you
        have by law. Anyone who interacts with the vault contract directly, against the
        closed-top-up notice above, does so at their own risk; on-chain transactions cannot be undone.
      </p>

      <h2>8. Privacy and security</h2>
      <p className="mute">
        How data is handled is set out in the <a href="/privacy">privacy policy</a>, and the threat
        model in <a href="/security">security</a>. Velta never asks for your seed phrase or private key.
      </p>

      <h2>9. Changes</h2>
      <p className="mute">
        Velta may update these terms as the product changes. The effective date above will change
        with them, and continued use after an update means you accept the updated terms. Material
        changes affecting money features will be published before those features open.
      </p>
    </Shell>
  );
}

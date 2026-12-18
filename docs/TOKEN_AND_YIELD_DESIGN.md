# Credit token and vault yield — design only

Status: **design, not built, not deployed.** Nothing here is live, no
contract exists for it, and nothing in this document is an offer of any
kind. It records how Velta would add the two Raeto-style features that
carry the most risk, and what has to be true before either ships.

## 1. Credit token ("vCREDIT")

**What it is.** An ERC-20 on Robinhood Chain (4663) that represents prepaid
AI credit, 1 vCREDIT = $1 of model spend at upstream cost (Velta fee 0).

**Mint and burn rules.**

- Minted only by the audited Velta vault, only 1:1 against USDG deposited
  and locked in that vault. No owner mint, no premint, no team allocation.
- Burned when credit is spent (the vault's `settle` burns the settled
  cost) or when the holder redeems for USDG.
- Total supply can never exceed USDG held by the vault; an invariant test
  and the on-chain monitor (`lib/vault-monitor.js`) check
  `totalSupply <= reserves` on every block range they read.
- Transferable or not is an open decision. Non-transferable (soulbound to
  the depositor) is far simpler legally and is the default proposal.

**What it is not.** Not an investment, no price target, no yield, no
governance, no treasury, no exchange listing by Velta.

**Prerequisites before any deployment.**

1. External audit of the vault and token together, with all findings fixed.
2. Legal review in the operator's jurisdiction (stored-value / e-money
   rules, consumer terms, sanctions screening).
3. Terms of service naming the legal entity and governing law.
4. Kill switch on mint, plus a redemption path that stays open when minting
   is paused.

## 2. Vault yield

**What it would be.** Idle USDG in the vault lent to a third-party lending
market (Raeto uses Morpho), with interest paid to depositors as AI credit.

**Why it is the riskiest feature.**

- Interest-bearing deposits look like a regulated product (deposit-taking
  or a security) in many jurisdictions.
- Third-party smart-contract and liquidity risk lands on user funds: a
  lending market can pause withdrawals or take a loss.
- Rates move; any number shown to users must be labelled "variable, not
  guaranteed" and sourced live.

**Minimum design if it ever ships.**

- Opt-in per deposit, never default; principal at risk stated plainly.
- Only a fixed, allowlisted market; allocation cap per market; withdraw
  queue with a stated maximum delay.
- Interest paid only as non-transferable credit, never as a token with a
  market price.
- Separate audit of the strategy contract; on-chain monitor alerting on
  share-price drops.

**Recommendation.** Ship the credit token (section 1) first, if at all.
Treat yield as a separate product with its own legal sign-off. It may
never ship.

## 3. What the site says meanwhile

`/roadmap` lists both as "design only, not live", and nothing on the site
can be bought. `/status` stays the single place where the server reports
what is switched on.

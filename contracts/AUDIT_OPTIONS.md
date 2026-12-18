# VeltaVaultV2 — external audit options (researched 2026-12-17)

Target: `VeltaVaultV2` `0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248`,
Robinhood Chain 4663, single Solidity contract (660 lines incl.
comments; ~500 nSLOC class), USDG underlying, operator-custodial within
user allowance + 2 USDG/day per-user cap. Packet: `AUDIT_PACKET.md`.
Public top-up stays closed until an external review is done and
findings addressed (the operator's order). No one has been contacted; no
signup, no payment. Prices below are public ranges, not quotes.

## Ranked options

### 1. HeyResearch (HEY Research Lab) — independent paid review

- Known reviewer: reviewed Quiver v6 and governance v1–v4 for the operator,
  free rounds closed 2026-12-06. Paid pricing quoted to the operator
  2026-12-06: Diff $250 / **Small $800** / Medium $2,000 / Large from
  $4,000, fixed quote, one retest included, 25% off if paid in $HEY.
  (Source: the operator's own records, `~/memory/people/heyresearch.md`.)
- Fit: a single small vault is plausibly "Small" ($800, or $600 in
  $HEY); they know Robinhood Chain and the operator's code style; turnaround
  on past rounds was days.
- Honest limit: they are an independent reviewer, **not a formal
  auditor** (their own clarification). Public wording must stay
  "reviewed by HEY Research Lab", never "audited" / "safer". One team,
  no contest breadth.
- They need: scope message (contract address, source/repo, packet),
  then their fixed quote confirmation before work.

### 2. Pashov Audit Group — boutique private audit

- Fixed-price quote by lines/complexity/timeline, reply usually within
  hours; single contracts estimated 3–5 days
  (https://www.pashov.com/ , https://web3security.ai/auditors/pashov-audit-group/).
- Public pricing references put boutique/independent audits at
  $5K–$60K and Pashov specifically ~$15K–$60K+
  (https://www.smartcontractaudit.com/guides/smart-contract-audit-pricing-2026 ,
  https://fourthweb.org/auditors/pashov-audit-group). A 660-line vault
  would presumably quote at/below the low end, but that is a guess
  until scoped — do not budget on it.
- Fit: real audit firm report, fast, senior competitive auditors.
  Cost is 10–20× HeyResearch; hard to justify before any TVL exists.
- They need: scope form / email with repo, commit, nSLOC, timeline.

### 3. Immunefi audit competition — contest

- Live small example: Polyester, ~2,236 nSLOC, $25,000 pool, 12 days
  (https://immunefi.com/audit-competition/audit-comp-polyester/information/).
  Smaller pools seen: Quantus $20,000 (15 days,
  https://immunefi.com/audit-competition/audit-comp-quantus/information/).
  Platform fee on top (list price $15,000 in one public proposal).
- Fit: many eyes, public report. Pool + fee makes it the most
  expensive realistic option here, and a tiny pool buys little
  researcher time. Overkill pre-TVL.
- They need: funded pool, public code, competition window, judging.

### 4. Cantina / Spearbit — curated contest or pod

- No public rate card; pools referenced $30K–$150K+, Spearbit pods
  ~$32.5K–$48K/week (2024 proposal)
  (https://flexe.io/blog/best-smart-contract-audit-firms/ ,
  https://boxmining.com/top-blockchain-security-firms/).
- Fit: strongest names, priced for funded protocols. Not realistic
  for Velta's current stage; listed so the comparison is complete.

### Market context

Sherlock's 2026 market reference: simple contracts $5,000–$20,000,
most DeFi audits $25,000–$100,000, re-audit pass $5,000–$20,000
(https://idealogic.io/blog/smart-contract-audit). Code4rena wound
down in 2026, so it is not an option for new work
(https://defisec.info/blog/smart-contract-audit-contest).

## Recommendation

HeyResearch Small review first ($800 fixed, one retest): it matches
the contract size, the chain, and the budget reality, and the packet
is already written for exactly this. Be honest in public copy:
"reviewed by HEY Research Lab", not "audited". If/when allowlist
top-up shows real deposits, step up to a boutique firm audit
(Pashov-class) before raising caps or opening public top-up; a
contest only makes sense once TVL justifies a $20K+ pool.

## What every option needs from the operator

1. Frozen scope: `VeltaVaultV2.sol` at the deployed address, source
   verified (Sourcify exact_match), `AUDIT_PACKET.md`, test suite.
2. Explicit trust-model disclosure (operator-custodial within
   allowance/cap) — already in the packet; do not soften it.
3. Decision on report publication (public report vs private).
4. Payment method and amount agreed in writing before work starts.

## Draft outreach (English, copy-paste ready — NOT sent)

### To HeyResearch

```
Hi, following up on your paid review pricing from December 6.

I would like a fixed quote for a Small review of a new contract:
VeltaVaultV2, a single Solidity vault (660 lines including comments)
deployed on Robinhood Chain (4663) at
0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248, source verified on
Sourcify (exact match).

It holds USDG in an internal ledger: user deposit/withdraw, an
operator that can pre-charge a hold only within a user-set allowance
and a 2 USDG/day per-user cap, settle/refund, 1-hour hold expiry with
permissionless reclaim, kill switch that never blocks withdrawals.
Public top-up is closed until this review is done. I have an audit
packet ready with the threat model, known limitations, and test
evidence (forge 60/60 including fuzz/invariant).

Is this Small scope at $800 with one retest, and what timeline would
you need? Happy to send the packet and source first.
```

### To a boutique firm (e.g. Pashov)

```
Hello, I would like a fixed-price quote for a smart contract audit.

Scope: one Solidity contract, VeltaVaultV2 (660 lines including
comments), deployed on Robinhood Chain (chainId 4663) at
0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248, Sourcify exact-match
verified. It is a USDG ledger vault: deposit/withdraw (incl. EIP-712
signed withdraw), operator pre-charge within user allowance and a
2 USDG/day per-user cap, settle/refund with hash-only call records,
hold expiry/reclaim, kill switch, owner/operator rotation.

We have an audit packet with threat model, known findings from
internal review, and a Foundry suite (60 tests incl. fuzz/invariant).
Public deposits are closed pending this audit.

Could you quote price and timeline, and confirm what you need from
us to start?
```

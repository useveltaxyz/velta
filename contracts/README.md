# Velta contracts

**The vault is deployed on Robinhood Chain (4663) at `0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248`. Not formally audited. Public top-up and deposits are not open and no money is being accepted.**
Internal self-review: `AUDIT_NOTES.md`. What a deploy would need, in order,
with simulated gas: `DEPLOYMENT_PACKET.md` (recommendation there: deploy
neither contract yet — no receipts server exists, and VCredit's spend flow
and legal basis are undecided).

## What is here

- `src/ReceiptAnchor.sol` — one immutable Merkle root per completed UTC
  hour at or after an immutable `earliestHourId`, operator-only with
  two-step rotation. Proof verification derives the path shape from the
  anchored `leafCount` + index, so internal-node/truncated proofs fail.
  Tree rules match `../lib/receipts.js` byte for byte (SHA-256, 0x00 leaf /
  0x01 node prefixes, positional pairs, odd node promoted); a pinned
  cross-language vector is asserted in both test suites. A root proves a
  receipt was in the committed set — not that a call happened as described,
  that the price was fair, or that nothing was omitted.
- `src/VCredit.sol` — 6-decimal credit minted only against measured USDG
  received (1:1), burned on redemption. **No owner, no pause, no freeze, no
  admin mint, no seize/sweep, and no spend path yet.** **No fee, forever:**
  `redeemFeeBps` is a compile-time constant 0 — no fee argument, recipient,
  accrual or claim function exists in the bytecode, and redemption always
  pays out the full burned amount.
  Plain transfers of USDG to the contract (instead of `deposit()`) are
  stuck surplus by design. It does not invest reserves.
- `src/interfaces.sol` — verified 4663 constants and read interfaces only:
  ERC-8004 Identity/Reputation, Morpho VaultV2Factory + Vault V2 user
  surface. No adapter implementation, nothing wired to VCredit, and the
  file itself explains why.
- `sim/anvil_sim.py` — local anvil (31337) full-flow simulation; refuses any
  other chain, uses unlocked dev accounts, no keys.

## Verified read-only, 2026-12-17 (chain 4663, block 139,832,993)

One read-only RPC batch against official sources, plus two `eth_estimateGas`
constructor simulations. No transaction was broadcast.

- USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`: code present,
  `symbol()="USDG"`, `decimals()=6`. Constructor argument, not hardcoded in
  VCredit; re-verify before any deploy (issuer proxy).
- ERC-8004 is still a **Draft** EIP, but Robinhood Chain Mainnet *is* listed
  in the official erc-8004-contracts README: Identity
  `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` (`name()="AgentIdentity"`,
  `symbol()="AGENT"`, `getVersion()="2.0.0"`) and Reputation
  `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` (`getVersion()="2.0.0"`),
  code present on 4663. Upgradeable proxies; no Validation Registry address
  is officially published for 4663, so none is written here. Optional
  external directory at most, never proof of trust.
- Morpho, from morpho-org's own registry (sdks PR #841, 4663 is Vault V2
  only): Blue `0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010`, VaultV2Factory
  `0x0FBad98595b0186dA120E41f77C102beb49f803c`. The Steakhouse USDG Vault V2
  `0xBeEff033F34C046626B8D0A041844C5d1A5409dd` named in Morpho's docs checks
  out on-chain (`isVaultV2` true, `asset()` is USDG, `maxWithdraw` 0 as
  documented for Vault V2). **No individual Blue market was selected or
  verified, and no yield adapter was built**: lending VCredit reserves
  would break its locked 1:1 property, and the shortfall/liquidity/legal
  decisions come first.

## Tests

```bash
export PATH="$HOME/.foundry/bin:$PATH" && forge test   # 15 tests, incl. 2x 256-run fuzz
node --test ../tests/receipts.test.js                  # 7 tests, pinned vector
anvil --port 8791 & python3 sim/anvil_sim.py           # local full flow + gas
```

No downloaded dependencies: the test file declares the three cheatcodes it
uses, and contracts are plain Solidity 0.8.26 (no OpenZeppelin).

## Unproven / not decided

- No deployment and no real-USDG interaction beyond a constructor gas
  simulation (no funds, no fork test). Issuer freeze/pause/upgrade of USDG
  itself remains outside VCredit's control.
- Internal self-review only; own ERC-20 implementation is the first thing
  an external reviewer should read. `../lib/receipts.js` `verifyProof` is
  still caller-shaped and must not become a trust boundary (AUDIT_NOTES #6).
- Legal/operator review is missing for issuing a redeemable credit,
  holding customer USDG, and for the gated
  marketplace in `../lib/marketplace.js`.
- Anchoring needs a receipts server first, then an operator wallet, a
  schedule, and decisions on empty hours (currently: not anchored) and on
  where receipts/salts are kept.
- Any deploy needs the operator's explicit per-transaction confirmation with a
  simulated preview, per the standing on-chain rules.

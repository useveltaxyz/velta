# Velta contracts — internal review notes (2026-12-17)

**This is a self-review by the same side that wrote the code. It is not a
formal audit, not an external review, and must never be described as one.**
Update 2026-12-17 (no-fee order): the redemption-fee machinery
(`feeRecipient`, `accruedFees`, `claimFees()`, the 200 bps cap) was removed
from `VCredit` entirely; `redeemFeeBps` is now a compile-time constant 0
and redemption pays the full burned amount. Findings VC-1/VC-5 below are
kept as history of the earlier design — the code paths they describe no
longer exist. Suite re-run after removal: `forge test` 15/15, anvil sim
full flow OK with `redeemFeeBps == 0` (see `DEPLOYMENT_PACKET.md`).
Scope: `src/ReceiptAnchor.sol`, `src/VCredit.sol`, `src/interfaces.sol`,
plus a read of `../lib/receipts.js`. Nothing is deployed; no transaction was
broadcast anywhere during this work. On-chain checks were two read-only RPC
batches on chain 4663 (code/identity reads at block 139,832,993, then two
`eth_estimateGas` constructor simulations).

Checked, per contract: access control, backing/redeem accounting, pause (and
its deliberate absence), reentrancy, overflow/rounding, events, ERC-20
surface, hostile-underlying behaviour, and the trust model around the code.

## Findings fixed

| ID | Sev | Finding | Fix + regression test |
|---|---|---|---|
| VC-1 | High (availability) | `redeem()` pushed the fee to `feeRecipient` before paying the holder. If the USDG issuer froze that one address, **every** redemption would revert and all holders would be trapped, with no admin path out. | Then: fees accrued for pull-claim. **Superseded 2026-12-17: fee machinery removed entirely, `redeemFeeBps` constant 0.** |
| RA-1 | Medium (API misuse) | `verify` took a caller-shaped proof (sides + length supplied by the caller) and ignored `leafCount`, so an internal Merkle node with a truncated path verified as a "leaf". Harmless only if every integrator also re-derives the 0x00 receipt leaf — exactly the step people skip. | Path shape is now derived from anchored `leafCount` + `index`; wrong index, truncated, over-long and internal-node proofs all fail. Old entry point removed. `testAnchorAndCrossLanguageProof`, `testSingleLeafAndPromotedOddNode` |
| VC-2 | Medium | An underlying that returns `true` without moving tokens would burn credit for nothing (deposit was measured, payout was not). | `_payOut` measures the exact balance decrease or reverts the whole call. `testBonusAndLyingUnderlyingRejected` |
| VC-3 | Low | Deposit minted the measured delta unbounded: a bonus/rebase/callback donation during `transferFrom` would be minted to whoever called. | Delta above the requested amount reverts. Same test |
| RA-2 | Low | Any completed hour back to 1970 could be anchored, letting a fresh deployment backdate history. | Immutable `earliestHourId` constructor argument. `testAnchorGuards` |
| VC-4 | Low | ERC-20 edges: credit sent to the VCredit contract itself was stranded forever; `transferFrom(address(0), to, 0)` emitted a mint-shaped event; no race-safe allowance adjustment. | Self/zero transfers revert; `increaseAllowance`/`decreaseAllowance` added. `testCreditGuardsAndErc20` |
| VC-5 | Low | `amount * redeemFeeBps` could overflow-revert for absurd supplies; short returndata hit a generic decode revert; constructor accepted the contract itself as fee recipient (fees stranded) and a codeless underlying. | Explicit returndata check, constructor guards; fee math removed with the fee (2026-12-17). `testConstructorGuardsNoFeeOption`, fuzz tests |
| RA-3 | Info | A pending operator proposal could not be cancelled, only overwritten; proposing the current operator was accepted. | `cancelOperatorProposal()`, `SameOperator`. `testOperatorRotationTwoStepAndCancel` |

Already sound and kept: measured-delta minting (fee-on-transfer cannot mint
unbacked credit), exact invariant `reserves >= totalSupply` (no fee accrual exists),
reentrancy lock on every underlying-moving path (state written before payout,
`testReentrantUnderlyingBlocked`), two-step operator rotation, immutable
roots, `redeemFeeBps` constant 0 with no fee path at all, indexed events for every state change. `forge lint` warnings were
read one by one: the access-control-event ones are false positives (events
are emitted in the same function), `block.timestamp` only gates an hour
boundary where seconds of validator drift change nothing material, and the
`uint64` timestamp cast is safe for any real date.

## Open / accepted — read before any deploy

1. **Operator centralisation (ReceiptAnchor).** The operator is the only
   writer and the contract cannot check a root came from real receipts. A
   compromised operator can anchor false roots for still-empty completed
   hours; roots are immutable, so the only remedy is a new anchor plus a
   public statement. `anchoredAt` makes late backfills visible. No pause or
   guardian was added: a switch held by the same party is not a mitigation.
   Operator-key custody is the real control.
2. **No pause (VCredit), deliberately.** Holders can always redeem; the cost
   is that a bug found later cannot stop new deposits on-chain, only in the
   front end. A deposit-only pause guardian is the alternative design and is
   the operator's decision to make *before* deployment, not a silent default.
3. **Own ERC-20 implementation, no OpenZeppelin, no permit.** Small and
   tested, but this is the first thing an external reviewer should read.
4. **USDG itself.** It is a proxy with an issuer: freeze, pause, upgrade or
   depeg are outside VCredit's control. Plain-transfer USDG surplus is
   unrecoverable by design. (No fee recipient exists to strand fees.)
5. **No spend path.** VCredit has no operator burn/spend function, so it is
   not yet a billing system. How credit would pay for inference, and whether
   issuing a redeemable credit / holding customer USDG is lawful for the
   operator, are undecided product and
   legal questions. Do not deploy VCredit to "have the contract ready".
6. **`../lib/receipts.js` `verifyProof` is still caller-shaped** (the RA-1
   shape, off-chain). It was not changed here — file ownership in this task,
   and today only tests call it — but it must not become a trust boundary:
   either verify through the contract's indexed `verify` or add an indexed
   JS verifier first. This is the one known follow-up in the JS library.
7. **ERC-8004 is a Draft EIP with upgradeable proxies**; the official README
   publishes no Validation Registry for 4663. Reputation feedback reads were
   deliberately not declared from prose — copy them from the official ABI at
   integration time. A registry entry is never proof of trust.
8. **No Morpho adapter, on purpose.** Blue, the VaultV2Factory and the
   Steakhouse USDG Vault V2 are verified (see `src/interfaces.sol`), but
   lending VCredit reserves breaks locked 1:1 backing, Vault V2 `max*`
   functions always return 0, and withdrawal depends on vault liquidity,
   gates, curator/allocator roles and fees. Shortfall bearer, idle buffer
   and legal basis are undecided; no individual Blue market was selected.
9. **Unproven:** any interaction with real USDG beyond a constructor
   `eth_estimateGas` simulation (no funds, no fork test — a fork would have
   meant hammering a public RPC for state, and the constructor simulation
   plus mock suite cover the logic), gas on 4663 for state-changing calls,
   and everything about anchoring operations (schedule, empty hours, where
   receipts/salts live).

## Evidence

- `forge test`: **15/15 passed** after fee removal (16/16 before it,
  including two 256-run fuzz tests: backing invariant, two holders never
  sharing backing).
- `node --test tests/receipts.test.js`: **7/7 passed**; the pinned
  cross-language Merkle vector still verifies in Solidity at index 1 of 3.
- Local anvil (31337) full flow in `sim/anvil_sim.py`: deploy, anchor,
  verify, deposit, redeem — all succeeded, final
  `totalSupply == reserves`, `redeemFeeBps == 0`, full payout. Gas numbers
  are in `DEPLOYMENT_PACKET.md`.

## VeltaVault (added 2026-12-17, operator build order steps 1-7)

`src/VeltaVault.sol`: vault + internal USDG ledger (not a token, no fee
anywhere), deposit/withdraw + EIP-712 signed withdraw (nonce/deadline),
operator preCharge/settle/refund with per-key 10 USDG/day gross cap,
CallRecorded hash-only records, kill switch that never blocks withdraw/
refund, two-step owner (Safe-ready) + operator, no proxy. Invariant
reserves >= balances + held + operatorBalance, fuzz/invariant tested
(forge 32/32 total). Trust bound stated in NatSpec: operator can
pre-charge within cap without the contract verifying an off-chain call;
cap, single-use callIds and indexed records bound and expose it. NOT
deployed, NOT audited externally; audit required before public top-up.
Preview: `VAULT_DEPLOY_PREVIEW.md`.

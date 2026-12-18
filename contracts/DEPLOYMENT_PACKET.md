# Velta contracts — deployment packet (NOT deployed, refreshed 2026-12-17)

Nothing in this packet has been broadcast. Vault / vCREDIT / on-chain are
**not live**. Every transaction below needs the operator's own wallet, a fresh
simulated preview at signing time, and his separate explicit approval
**per transaction** — approval for one row never covers the next, and any
changed chain/recipient/amount/argument means re-preview. No key is ever
shared in messages; the operator signs personally.

**NO FEE, FOREVER.** `VCredit.redeemFeeBps` is a compile-time constant
`0` in the bytecode. There is no fee constructor argument, no fee
recipient, no accrued-fee balance and no `claimFees()` — the fee option
was removed from the code (2026-12-17), not merely defaulted to zero, so
no deployer choice can ever make a deployment of this bytecode charge a
redemption fee. Redemption always pays out the full burned amount.

Recommendation up front: **these are two separate decisions, not a bundle.**
ReceiptAnchor only becomes useful once a server actually produces receipts
to anchor. VCredit holds other people's USDG and should not be deployed
until the spend flow and the legal question in `AUDIT_NOTES.md` are
answered. Deploying either one now, just to have an address, is not
recommended.

## Inputs the operator must supply (exact list — all currently missing)

1. Chain confirmation: Robinhood Chain mainnet 4663 (or a named testnet).
2. Deployer wallet **address** `<OPERATOR_DEPLOYER_ADDRESS>` (his, funded with
   gas; never a key).
3. ReceiptAnchor only: operator wallet address
   `<OPERATOR_ADDRESS>` (can differ from deployer; this key is the
   whole trust model) and `earliestHourId` — proposed default: the UTC
   hour of deployment, computed and shown in the preview.
4. VCredit only: his explicit choice on no-pause (current code) vs a
   deposit-only pause guardian (a code change + re-review if he picks the
   guardian). There is **no fee input to supply** — see above.
5. Optional real-flow test: the exact small USDG amount of his own money he
   wants used, or "no real-flow test".

## Constructor arguments (placeholders until the operator supplies addresses)

```
ReceiptAnchor(operator = <OPERATOR_ADDRESS>,
              earliestHourId = <DEPLOY_HOUR_UTC>)
VCredit(underlying = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168)  # USDG, re-verify at preview
# VCredit.redeemFeeBps = 0  (constant in bytecode; not an argument, cannot be set)
```

USDG was read-only verified on 4663 on 2026-12-17 (code present,
`symbol()="USDG"`, 6 decimals). Re-read it in the signing preview anyway:
it is an issuer proxy. A read-only refresh attempt on 2026-12-17 evening
could not reach the 4663 RPC from this environment (proxy 403), so no
4663 number below is newer than that morning's read — the preview must
re-verify USDG code/symbol/decimals and re-run `eth_estimateGas` live.

Creation-bytecode fingerprints of the exact build this packet describes
(Solidity 0.8.26, optimizer 200 runs; verify the initcode hash in the
preview before signing — a different hash is a different contract):

| Contract | Creation bytecode | sha256 |
|---|---:|---|
| ReceiptAnchor | 2,990 bytes | `46eac459187a85da4c2464487622417cdac9252c55abecd2832fd3333f6b41f0` |
| VCredit | 3,813 bytes | `cc98786b69720d27343040c7003d37d756af16020bc4eb4a2ea5e6443b5a4390` |

## Transaction order (each row = its own preview + "gas")

| # | Tx | From | Notes |
|---|---|---|---|
| 0 | *(read-only)* re-verify chain id 4663, USDG code/symbol/decimals, deployer balance, fresh `eth_estimateGas` + gas price for row 1/3 | — | No signature |
| 1 | Deploy `ReceiptAnchor(<OPERATOR_ADDRESS>, <DEPLOY_HOUR_UTC>)`, value 0 | `<OPERATOR_DEPLOYER_ADDRESS>` | Only when receipts exist to anchor |
| 2 | *(read-only)* read back `operator()` / `earliestHourId()`, verify source on the explorer | — | Source verification is not a chain tx |
| 3 | Deploy `VCredit(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168)`, value 0 | `<OPERATOR_DEPLOYER_ADDRESS>` | Separate decision; see above |
| 4 | *(read-only)* read back `underlying()` / `redeemFeeBps()==0` / `totalSupply()==0` / `reserves()==0`, verify source | — | `redeemFeeBps` must read 0 |
| 5 | Optional: USDG `approve(VCredit, amount)` — exact amount only, never unlimited | the operator's own wallet | Amount he names |
| 6 | Optional: `deposit(amount)` | the operator's own wallet | Simulated first; stop on any revert |
| 7 | Optional: `redeem(amount)` | the operator's own wallet | Pays out the full amount; no fee exists to accrue or claim |

No ERC-8004 registration and no Morpho transaction is in this packet:
interfaces/constants only, no order to register an agent or move funds into
a vault.

## Exact per-transaction preview checklist

Before the operator signs **any** row above, the preview shown to him must state,
for that one transaction only:

- [ ] Chain: Robinhood Chain mainnet, chain id 4663 (re-read live, not assumed)
- [ ] From: `<OPERATOR_DEPLOYER_ADDRESS>` (or his named wallet for rows 5–7),
      and its current ETH balance
- [ ] Action in plain words + decoded calldata/initcode: contract name,
      every constructor/function argument in human-readable form
      (operator, earliest hour, underlying) — no blind signing
- [ ] Initcode sha256 matches the fingerprint table above (deploys only)
- [ ] Value: 0 ETH (deploys); exact USDG amount (rows 5–7), approve is
      exact-amount, never unlimited
- [ ] Simulation result (`eth_call` / `eth_estimateGas` against live 4663
      state): success, or **stop — a reverting simulation is never broadcast**
- [ ] Gas limit from the fresh estimate, current gas price, and the maximum
      ETH cost (`gas × gas price`) plus expected balance after
- [ ] What is irreversible about this row (immutable args, no pause, no
      admin rescue) in one line
- [ ] the operator's explicit approval for **this** row; any change to chain, from,
      arguments or amount voids it and needs a new preview

After broadcast: report tx hash, gas used, remaining balance, and the
row 2/4 read-backs before proposing the next row.

## Gas, from simulation (not a quote)

Local anvil 31337 full flow (`sim/anvil_sim.py`, re-run 2026-12-17 after
fee removal), plus the 2026-12-17 morning read-only `eth_estimateGas`
constructor simulation on 4663 for ReceiptAnchor (bytecode unchanged
since). The old VCredit 4663 estimate (973,574) is **void** — that bytecode
still had the fee machinery; the current build must be re-estimated live
at preview time (RPC unreachable from here on the refresh attempt, above).
Actual gas varies with arguments and state; the ETH cost is
`gas × gas price at preview time` and is deliberately not quoted here,
because a stored gas price would be stale by signing time.

| Call | Anvil gasUsed (2026-12-17) | 4663 estimateGas |
|---|---:|---|
| Deploy ReceiptAnchor | 664,956 | 671,171 (2026-12-17, same bytecode) |
| Deploy VCredit | 825,203 (mock underlying) | — re-estimate at preview (real USDG proxy `decimals()` will differ) |
| `anchorRoot` | 71,422 | — |
| USDG `approve` (mock) | 44,273 | real USDG proxy will differ |
| `deposit` | 112,695 | — |
| `redeem` (full payout, no fee) | 80,658 | — |

## Test / simulation evidence (2026-12-17, after fee removal)

- `forge test`: **15/15 passed**, including two 256-run fuzz tests
  (backing invariant `reserves == totalSupply`, two holders never sharing
  backing) and `testDepositRedeemNoFeeEver` / `testConstructorGuardsNoFeeOption`
  asserting `redeemFeeBps()==0` and full-amount redemption. (Was 16/16;
  the fee-accrual and frozen-fee-recipient tests were removed with the fee
  machinery they tested.)
- Anvil sim: deploy, anchor, verify, approve, deposit 100, redeem 40 —
  all succeeded; final `totalSupply == reserves == 60,000,000`,
  `redeemFeeBps == 0`, redeemer received the full 40,000,000. Local
  31337 only; nothing broadcast anywhere else.

## Risks and rollback

- Both contracts are immutable and non-upgradeable. ReceiptAnchor rollback =
  deploy a new anchor and say so publicly; old roots stay readable forever.
  VCredit rollback = stop deposits in the front end, holders redeem in
  full; there is no admin rescue, freeze or sweep, including for
  plain-transfer surplus.
- A wrong constructor argument is permanent. The preview must show operator,
  earliest hour and underlying in human-readable form, decoded from the
  actual initcode, before any signature.
- Operator-key compromise can anchor false roots for empty completed hours.
  USDG issuer freeze/upgrade/depeg is outside VCredit's control. There is
  no fee recipient whose key could strand anything — no fee exists.
- Internal self-review only (`AUDIT_NOTES.md`) — not a formal audit. Public
  copy may not call any of this audited, live, yield-bearing or trustless.
- Legal/operator review is missing for issuing a redeemable credit and
  holding customer USDG. (No redemption fee is charged, so that question
  is gone; the custody/issuance questions are not.)

## Blockers (exact, current)

1. `<OPERATOR_DEPLOYER_ADDRESS>` and, for ReceiptAnchor,
   `<OPERATOR_ADDRESS>` — not supplied; no wallet/key is held here.
2. Gas funding in that deployer wallet (amount set by the live preview).
3. the operator's separate explicit approval per transaction, after each preview.
4. Legal/operator review + spend-flow decision before any VCredit deploy
   that would hold other people's USDG; receipts server before
   ReceiptAnchor is useful.
5. Fresh read-only 4663 verification + `eth_estimateGas` at preview time
   (RPC unreachable from this environment on 2026-12-17 evening).

## Verified external references (2026-12-17, read-only)

Full detail and caveats live in `src/interfaces.sol`. In short: ERC-8004
Identity `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` and Reputation
`0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` are listed for Robinhood Chain
Mainnet in the official erc-8004-contracts README and answer
`getVersion()="2.0.0"` on 4663 (Draft EIP, upgradeable proxies, no official
Validation address). Morpho Blue `0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010`
and VaultV2Factory `0x0FBad98595b0186dA120E41f77C102beb49f803c` come from
morpho-org's own registry (sdks PR #841); the Steakhouse USDG Vault V2
`0xBeEff033F34C046626B8D0A041844C5d1A5409dd` is named in Morpho's docs,
`isVaultV2` returns true and `asset()` is USDG. No individual Morpho Blue
market was selected or verified, and no adapter was built.

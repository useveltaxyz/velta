# VeltaVaultV2 — deploy preview packet (NOT deployed, 2026-12-17)

**Nothing has been signed, broadcast, or deployed. Top-up / public
deposits stay CLOSED and no money is being accepted.** This packet is
the pre-signing preview for ONE possible deploy transaction on
Robinhood Chain mainnet 4663. Deployment still needs the operator's explicit
"gas" for that one transaction, after a fresh re-estimate at signing
time (gas price, operator nonce, and initcode hash re-checked in the
signing preview — if any of them changed, this packet is stale).
Deploying, if it happens, does **not** open top-up, wire billing, or
enable a signer: those are separate decisions, and public top-up
waits for an external audit of v2 (see "Audit next" below).

VeltaVaultV2 is the fixed successor to the deployed, immutable v1
(`VeltaVault` at `0xa016fA5B0b2C139fBC5405d0D90138B1b5d98Af6`, see
`VAULT_DEPLOYED.md` and `AUDIT_PACKET.md`). v1 stays as-is; nothing in
this packet touches it. **No fee, forever** (no fee parameter,
recipient, or skim in the code), **no proxy / no upgrade path**, and
the vault is not an ERC-20 — balances are an internal ledger mapping.

## The one deploy transaction (exact preview)

| Field | Value |
|---|---|
| Chain | Robinhood Chain mainnet **4663** (verified `eth_chainId` = 4663) |
| From (deployer = operator) | `0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6` |
| To | — (contract creation) |
| Value | **0 ETH** |
| Data | initcode below: **11,077 bytes**, sha256 `d18ba514d1c7274864226730976b8899b4807e7d351aeb6c6b776cbc94f496cd` |
| Predicted address | `0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248` **only if** this deploy is the operator's next transaction at nonce 9; any intervening operator tx changes it |
| Creation simulation | `eth_call` with the exact initcode from the operator address succeeded and returned the 10,097-byte runtime (read-only, nothing broadcast) |

Constructor (exact):

```
VeltaVaultV2(
  underlying = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168,  # USDG, 4663
  owner      = 0xf128e7c11ac38a718b5f404803ae0f937824bc4d,  # Velta Safe
  operator   = 0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6   # billing hot key
)
```

- USDG re-verified read-only in the same pass: `symbol() = "USDG"`,
  `decimals() = 6`, code present (170 bytes, issuer proxy).
- Owner address has code on-chain (123 bytes). Its control
  structure/threshold is **not asserted here** — treat "Safe" as a
  name, not a security property, and never describe it publicly as
  multisig protection.
- Operator address is an EOA (no code), nonce **9** at read time.

## Bytecode

- Creation bytecode: **10,981 bytes**, sha256
  `5f96d228a9543058e59236aa2326fe62db859464e072e1e87ebc8f439396f744`
  (solc 0.8.26, optimizer 200 runs, `foundry.toml` as committed).
- Initcode (creation + ABI-encoded constructor args above):
  **11,077 bytes**, sha256
  `d18ba514d1c7274864226730976b8899b4807e7d351aeb6c6b776cbc94f496cd`.
- Deployed runtime: **10,097 bytes** (EIP-170 limit 24,576; artifact
  `deployedBytecode` and the anvil/`eth_call` runtime agree).
- For scale vs v1: creation bytecode is 1,928 bytes larger than v1's
  9,053 bytes (allowance + per-user cap + hold expiry/reclaim +
  revoke/cancel paths).

## Gas estimate (read-only, 2026-12-17 21:19 WIB, blocks 140,370,434–140,370,575)

Read from the public Robinhood Chain RPC
(`https://rpc.mainnet.chain.robinhood.com`) with `eth_estimateGas` /
`eth_gasPrice` / `eth_getBalance` only — no signing, no broadcast.
Two samples seconds apart; the estimate was identical, the gas price
moved slightly:

| Read | Sample 1 | Sample 2 |
|---|---:|---:|
| `eth_estimateGas` (from operator, exact initcode, value 0) | 2,370,482 | 2,370,482 |
| `eth_gasPrice` | 0.02005 gwei | 0.020186 gwei |
| Max ETH cost (estimate × gas price) | 0.0000475281641 ETH | **0.000047850549652 ETH** |

- Latest-block base fee at read time: 0.020046 gwei;
  `eth_maxPriorityFeePerGas` answered 0.
- **Operator ETH balance: 0.000921857648738219 ETH** — about 19.3×
  the sample-2 max cost, so the deploy is covered at these prices
  with ~0.000874 ETH left over. No top-up of the operator wallet is
  needed for this one transaction at current prices.
- These are snapshot numbers, not a quote. The signing preview must
  re-run the estimate and name the exact gas limit, max fee per gas,
  and max total ETH cost before operator says "gas". Actual cost =
  `gasUsed` × effective gas price and will differ slightly.

## Local verification (anvil 31337, mock USDG 6 decimals)

- `forge test`: **60/60** (3 suites, incl. 28 VeltaVaultV2 tests:
  allowance bounds, fresh-keyId cap regression, hold-expiry boundary
  fuzz, kill-switch matrix, revoke/cancel paths, reentrant
  underlying, invariants).
- Anvil full flow (`sim/anvil_vault_v2_sim.py`, local only, refuses
  any chain but 31337; run at the **default** 2 USDG/day per-user
  cap): deploy → exact approve → deposit 100 → `setOperatorAllowance`
  10 USDG / 7 days → `preCharge` 1.2 → `settle` 0.8 (0.4 refunded) →
  `preCharge` 0.8 with a fresh keyId (daily cap now full; a further
  fresh-keyId charge reverts, checked via `eth_call`) → warp +3,601s
  past the 1-hour hold expiry (`settle` after expiry reverts, checked
  via `eth_call`) → `reclaimExpired` by a third party with no role →
  `withdraw` 10 → `withdrawOperator` 0.8.
  Final state asserted: alice ledger = totalBalances = reserves =
  totalLiabilities = 89.2 USDG, totalHeld = operatorBalance = 0,
  allowance remaining 8 USDG (10 granted − 2.0 gross; settle/reclaim
  restore nothing), reclaimer received nothing.

| Tx (anvil sim, mock underlying) | gasUsed |
|---|---:|
| deploy VaultV2MockUSDG (sim only) | 452,783 |
| deploy VeltaVaultV2 (mock underlying) | 2,347,825 |
| mock mint 1,000 (sim only) | 44,243 |
| USDG approve exact 100 | 44,273 |
| deposit 100 | 113,007 |
| setOperatorAllowance 10 / 7 days | 67,920 |
| preCharge 1.2 (cold) | 209,187 |
| settle 0.8 (refund 0.4) | 73,370 |
| preCharge 0.8 (warm, fresh keyId) | 172,184 |
| reclaimExpired (third party, after warp) | 44,574 |
| withdraw 10 (plain) | 56,990 |
| withdrawOperator 0.8 | 66,626 |

Sim deploy gas (2,347,825) is close to but below the mainnet
estimate (2,370,482): real USDG is a proxy, so its `decimals()` call
in the constructor costs slightly more than the mock's. The mainnet
`eth_estimateGas` above is the number that matters.

## Differences vs v1 (deployed)

| Area | v1 (deployed, immutable) | v2 (this packet, local only) |
|---|---|---|
| Daily cap | Per-`keyId`, default 10 USDG/day, hard max 1,000 — **bypassable with fresh keyIds** (AUDIT_PACKET C-H1) | Per-**user**, default **2 USDG/day**, hard max **100**; fresh keyIds cannot reset it. A per-user+key subtotal is tracked for accounting |
| Operator authorisation | None: operator could pre-charge any balance up to the (bypassable) cap | **User-set allowance, default 0**: no pre-charge at all until the user calls `setOperatorAllowance(amount, expiry)`; each hold decrements it gross, settle/refund/reclaim never restore it; `revokeOperatorAllowance()` stops future charges instantly. Nobody can grant for someone else, owner-as-operator included |
| Hold expiry | None: holds stranded forever if the operator key is lost (C-H2) | Holds expire after **1 hour**; `settle` reverts at/after expiry (an expired hold can never become operator funds); anyone may `reclaimExpired(callId)` in full to the user, unblockable by kill switch or operator revocation |
| Kill switch scope | Blocks deposit + preCharge + **settle** (refund/withdraw open) | Blocks **only deposit + preCharge**; settle of existing holds, refund, reclaim, withdraw, signed withdraw, nonce cancel, and allowance changes stay open. To freeze settlement too, the owner revokes the operator |
| Operator revoke | Two-step rotation only; incumbent keeps power until successor accepts (C-M3) | `revokeOperator()` zeroes the operator instantly and clears any pending proposal; preCharge/settle/refund then revert for everyone until a successor accepts (open holds release via reclaim within 1 hour) |
| Signed withdraw | EIP-712 domain `VeltaVault`/`1`, nonce + deadline, no invalidation (C-M1) | Domain version **`"2"`** (a v1 signature can never replay on v2) + `cancelWithdrawNonce()` to invalidate outstanding signatures; never paused |
| Cap/allowance admin | `setDailyCapPerKey` | `setDailyCapPerUser` (raising the cap never overrides a user's allowance) |

Unchanged, deliberately or inherently:

- **No fee, forever; no proxy/upgrade;** measured-delta deposit
  credit; `CallRecorded` hashes + metadata only; plain-transfer
  surplus is stuck and nobody can recover it.
- `withdrawOperator` is still owner-only, bounded by
  `operatorBalance` (settled costs only), with **no timelock or
  allowlist** (C-M4 not fixed — the allowance bound caps how much can
  ever reach `operatorBalance` from a user, but the owner still
  chooses the payout address).
- USDG issuer risk (freeze/pause/upgrade/depeg, C-M2) is inherent to
  the underlying and unchanged.
- **Remaining trust, stated plainly:** within a user's granted
  allowance and the daily cap, the operator is still trusted — it can
  settle a hold up to the held amount with no on-chain proof a call
  happened. v2 bounds the loss; it does not verify billing honesty.
  Users should grant small, short-lived allowances. Do not describe
  v2 as non-custodial or trustless.

## Audit next — top-up stays closed

- v2 is **local, unaudited code**. Internal tests (60/60) and the
  anvil flow are evidence to re-run, not a review. **External audit
  of v2 before any public top-up** remains the gate (the operator's standing
  order); deploying v2 does not change that, and top-up/deposits/
  billing/x402 stay closed and unwired until the audit and the
  server-side pre-enable gates in `AUDIT_PACKET.md` §8 (authorization
  binding, receipt proof, durable journal, signer isolation, caps,
  monitoring, legal/disclosure) are closed and re-reviewed.
- If operator orders the deploy before the audit, it is a test
  deployment like v1: operator's own funds only for any test flow,
  each test transaction its own preview + "gas", source verification
  (Sourcify) right after deploy, and the deployed address pinned in
  server config only as a separate, reviewed change — env flags alone
  never enable anything.
- Whether operating this vault is lawful is a legal question this
  packet does not answer.

## Decision the operator must make

Say **"gas"** for this one deploy transaction (chain 4663, from the
operator address, value 0, initcode sha256
`d18ba514d1c7274864226730976b8899b4807e7d351aeb6c6b776cbc94f496cd`,
estimated max ~0.0000479 ETH at 21:19 WIB prices, operator balance
0.000921857648738219 ETH) — after the signing preview re-checks the
estimate, gas price, nonce, and initcode hash live. That "gas"
covers the deploy only: any test deposit/flow, env wiring, audit
engagement, and opening top-up are separate decisions. Or hold the
deploy until the external audit is done first; top-up stays closed
either way.

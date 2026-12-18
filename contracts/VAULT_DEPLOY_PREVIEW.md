# VeltaVault — deploy preview packet (NOT deployed, 2026-12-17)

The operator's build order 2026-12-17 20:35 WIB, steps 1–7. **Nothing has been
broadcast, signed, or deployed. Top-up is NOT open and no money is being
accepted.** Deployment needs the operator's per-transaction preview + explicit
"gas" for that one transaction. **Audit before public top-up** — opening
top-up before an external audit is off the table (the operator's own order).

## Design (as built)

- Chain: **Robinhood Chain mainnet 4663**. Asset: **USDG
  `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`**, re-verified read-only
  2026-12-17 (`symbol()="USDG"`, `decimals()=6`, chain id 4663).
  **No Velta token.** VeltaVault is not an ERC-20; balances are an internal
  ledger mapping.
- **No fee, forever:** no fee parameter, recipient, or skim in the code.
  Settled call costs go to `operatorBalance` at exact upstream cost only.
- `deposit(amount)` measured-delta credit (exact-amount approve first);
  `withdraw(amount)` plain; `withdrawWithSig(...)` EIP-712
  (domain `VeltaVault`/`1`), per-user nonce + deadline, anti-replay,
  relayable.
- Billing: operator `preCharge(user, keyId, amount, callId)` →
  `settle(callId, actualCost, modelHash, promptHash)` (diff refunded) or
  `refund(callId)` on failure. `callId` single-use; double settle/refund
  revert. Per-key daily cap default **10 USDG/day** (gross pre-charges,
  UTC day), owner-settable, hard max 1,000 USDG.
- On-chain record: `CallRecorded(callId, user, modelHash, promptHash,
  cost, timestamp)` — hashes + metadata only, never a raw prompt.
- Kill switch pauses deposit + preCharge + settle; **never** withdraw,
  signed withdraw, or refund. Owner + operator rotation are two-step
  (owner is Safe/multisig-ready). **No upgrade proxy.**
- Invariant: `reserves >= totalBalances + totalHeld + operatorBalance`,
  fuzz + invariant tested (see below). Plain-transfer surplus is stuck;
  owner cannot seize user funds.

## Constructor (exact)

```
VeltaVault(
  underlying = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168,  # USDG, 4663
  owner      = <OPERATOR_OWNER_ADDRESS>,     # ideally a Safe; two-step rotation
  operator   = <OPERATOR_ADDRESS>   # hot billing key, cap-bounded
)
value = 0 ETH
```

- Creation bytecode: **9,053 bytes**, sha256
  `5e1b859522015b5493daf7d659f079c59bc959ae3bd6d6df32eb0f1a59eedbcd`
  (solc 0.8.26, optimizer 200). Initcode = creation code + ABI-encoded
  constructor args (9,149 bytes with sim args, sha256
  `f6ed196bc7b3ca31eefee1d542ee8b38c316b5e7721b61475dee7fac8b1e3993` —
  recompute with the real owner/operator in the signing preview).
- Deployed runtime 8,169 bytes (under EIP-170).

## Gas (anvil 31337 sim, mock USDG — not a quote)

Real USDG is a proxy; its `decimals()` call costs slightly more. Fresh
`eth_estimateGas` + gas price on 4663 are mandatory in the preview;
ETH cost = gas × gas price at that moment, deliberately not quoted here.

| Tx | gasUsed (sim) |
|---|---:|
| deploy VeltaVault | 1,930,876 |
| approve exact | 44,273 |
| deposit | 112,985 |
| preCharge (cold / warm) | 178,443 / 141,440 |
| settle (partial refund) | 77,382 |
| refund | 48,306 |
| withdraw | 57,034 |
| withdrawWithSig (relayed) | 105,798 |
| withdrawOperator | 66,616 |

## Tests

- `forge test`: **32/32** (15 existing VCredit/ReceiptAnchor + 17
  VeltaVault: unit, 2 fuzz ×256, 2 invariants 32×64 handler calls —
  backing exact, conservation vs ghost ledger; replay/expired/wrong
  signer/high-s, cap + day reset, kill-switch matrix, reentrant
  underlying, surplus-not-seizable).
- Anvil full flow (`sim/anvil_vault_sim.py`): deposit → preCharge →
  settle → refund → withdraw → signed withdraw → operator withdraw,
  final reserves == liabilities asserted.
- Server: `npm test` **140 pass / 0 fail / 10 skipped** incl.
  vault-ledger (pre-charge/refund, cap, x402 402 challenge, fail-closed
  env gate, signing NOT wired) and vault-indexer (event decode/aggregate
  matched to the real contract event signatures).
- Dashboard `/vault` + `/api/vault`: honest not-live, disabled until a
  vault address exists. **Not deployed to production in this task.**

## Deployer wallet

No suitable dedicated Velta wallet exists on the server. The wallets
present belong to other projects (Granary/Quiver/Nest/Sotto/Fuelpass)
and must not be reused for a contract that will hold user USDG.
**A new dedicated Velta deployer/operator wallet is needed**, funded
with a small amount of ETH on 4663 for gas, plus a named owner address
(Safe preferred). Keys are never printed or pasted in chat.

## Decisions the operator must make before any broadcast

1. Confirm chain **4663** (vs Base).
2. Name the **owner** address (Safe?) and **operator** address, and
   create/fund the dedicated deployer wallet.
3. Say **"gas"** for the deploy transaction after seeing its exact
   preview (initcode hash, estimate, max ETH cost). That "gas" covers
   the deploy only — wiring env, opening top-up, and any test deposit
   are separate decisions, and public top-up waits for audit.

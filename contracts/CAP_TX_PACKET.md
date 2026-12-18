# VeltaVault cap reduction — Safe transaction packet (NOT broadcast)

Prepared 2026-12-17 on the operator's order: early-phase cap 1–2 USDG/day per
key. Chosen: **2 USDG/day**. Automation does not sign or broadcast this; the operator
executes it via the Velta Safe. Server-side cap already defaults/clamps
to 2 USDG (`lib/vault-ledger.js`), so server and chain agree once this
lands; until then the on-chain cap is still 10 USDG and top-up stays
closed pending external audit.

## Transaction (exact)

| Field | Value |
|---|---|
| Chain | Robinhood Chain mainnet, chainId 4663 |
| From (Safe) | `0xf128e7c11ac38a718b5f404803ae0f937824bc4d` (Velta Safe, vault owner) |
| To (vault) | `0xa016fA5B0b2C139fBC5405d0D90138B1b5d98Af6` |
| Value | 0 ETH |
| Operation | Call (0), no delegatecall |
| Function | `setDailyCapPerKey(uint256)` — owner-only |
| Argument | `2000000` (2 USDG, 6 decimals) |
| Selector | `0x71e1ef64` |
| Calldata | `0x71e1ef6400000000000000000000000000000000000000000000000000000000001e8480` |

Decoded intent: lower `dailyCapPerKey` from 10,000,000 (10 USDG) to
2,000,000 (2 USDG). Emits `DailyCapSet(10000000, 2000000)`. Nothing else
changes: balances, held, operatorBalance, kill switch, owner, operator
all untouched. Reversible by the same owner call with a new value
(hard max 1,000 USDG in contract).

## Simulation (read-only, 2026-12-17 ~2:10 PM UTC)

- Live state before: `dailyCapPerKey = 10000000`, `killSwitch = false`,
  reserves 4000 = operatorBalance 4000, totalBalances/totalHeld 0.
- `eth_call` from the Safe address with the exact calldata above:
  success, empty return (no revert).
- `eth_estimateGas` from the Safe: 30,369 gas (`0x76a1`). Safe execution
  adds its own overhead; gas price at check 0.0202 gwei
  (`0x1349fd0` wei), so vault-call cost ≈ 0.0000006 ETH. Re-check gas
  price in the Safe UI at signing; the Safe's own estimate is final.
- Non-owner callers revert `NotOwner` (covered by forge test
  `testDailyCapPerKeyAndNextDayReset`).

## Signing steps for the operator (Safe UI, phone)

1. Open the Velta Safe on Robinhood Chain, New transaction →
   Contract interaction.
2. To: vault address above. Value: 0.
3. Custom data / hex data: paste the calldata above exactly.
   If the UI decodes it, it must read `setDailyCapPerKey(2000000)`.
   Any other function/argument: stop, do not sign.
4. Simulate in Safe if offered, then sign/execute.
5. After execution, read back `dailyCapPerKey()` — must be `2000000`
   (dashboard /api/vault state shows it). Record the transaction hash.

## Notes

- Cap is gross pre-charge per key per UTC day; settle/refund do not
  restore cap space (contract + server agree).
- This packet does not open top-up. Opening still needs, in order:
  external audit passed, allowlist set (`VELTA_VAULT_ALLOWLIST`), then
  `VELTA_VAULT_TOPUP_ENABLED=1` + `VELTA_VAULT_AUDIT_PASSED=1`
  (see `checkTopUpAllowed` in `lib/vault-ledger.js`).

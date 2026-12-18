# VeltaVault — deployed (2026-12-17)

Deployed on the operator's explicit "Gas deploy vault" (2026-12-17 20:46 WIB)
after the exact preview. **Top-up / public deposits are NOT open.**
Operator test flow proven on-chain 2026-12-17 (deposit → preCharge →
settle → record → withdraw) with the operator's own funds; see test-flow
txs below and `AUDIT_PACKET.md`. Public top-up remains closed pending
external audit; no money is being accepted and Velta takes no fee.

- Chain: Robinhood Chain mainnet **4663**
- Vault: **`0xa016fA5B0b2C139fBC5405d0D90138B1b5d98Af6`**
- Deploy tx: `0xcbff7a8f1c76aaaf147a5bfda05ad259699d0bb1e85d8ecdc1ec7302a7081cc3`
  (block 140351888, status 1, gasUsed 1,933,710, value 0 ETH)
- Constructor: `VeltaVault(underlying, owner, operator)`
  - underlying (USDG): `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`
    (re-verified live: symbol USDG, 6 decimals)
  - owner (Velta Safe): `0xf128e7c11ac38a718b5f404803ae0f937824bc4d`
  - operator / deployer: `0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6`
- Initcode sha256 verified before signing:
  `94f863956d3e855c7841be320f0a6a80b593158d347c4c5e0d60fdcc4f09adee`
  (creation bytecode sha256
  `5e1b859522015b5493daf7d659f079c59bc959ae3bd6d6df32eb0f1a59eedbcd`)
- Pre-broadcast: estimateGas 1,950,224, gas price 0.020024 gwei,
  max cost ~0.000039 ETH; creation `eth_call` simulation succeeded.
- Operator ETH after deploy: 0.001434915 ETH.
- Read-backs: owner/operator/underlying as above;
  totalBalances = totalHeld = operatorBalance = reserves = 0;
  killSwitch = false; dailyCapPerKey = 10,000,000 (10 USDG).
- Source verification: **Sourcify exact_match** (job
  `2e73afdf-80f6-47ff-ae25-8eff68bc1b69`).
- No fee, forever: no fee parameter in the contract.

Operator test flow (2026-12-17, operator's own 0.5 USDG):
- approve: `0x678e37269a50637a0d924a750f78a3f92ee931f6098e2c4d509d51002277eba9`
- deposit 0.5: `0x0ccc11897e9da6ec93fbe7ff16efa336842912197afea10fcef9fd52abd992d3`
- preCharge 0.01: `0xd313576fb6d8935d9ec0337a3f387acc601ea46b0256c83c26b1972512577e17`
- settle 0.004 (+ record): `0x0e60ebd11437c8976ac9842781917a6d7d84c128866410646fe53a2be7e1c279`
- withdraw 0.496: `0xf0089a249adb89ef44fc1ccb947a4c6b0c1c2fabc7338ad43331b9bb8b226f51`
- Residual after flow: totalBalances 0, totalHeld 0,
  operatorBalance 4000 atomic (0.004 USDG settled test cost),
  reserves 4000 (read live via `/api/vault`, 2026-12-17).

Audit-prep (2026-12-17): internal review found no Critical/unprivileged
theft, but the operator is custodial in effect (unbound `keyId` makes the
daily cap bypassable; holds have no expiry/user reclaim) — full findings,
threat model, pre-enable gates and the external-audit decision are in
`AUDIT_PACKET.md`. Server read path hardened the same day (rate limit,
30s cache, chunked/capped RPC, pinned address, double-count fix, derived
billing/x402 flags staying false). No replacement contract deployed.

Server wiring stays fail-closed (`VELTA_VAULT_ENABLED` unset/off, no
signer wired, billing/x402 disabled). Enabling deposits/top-up or
operator signing wiring are separate decisions after external audit,
each with its own preview + "gas".

## VeltaVaultV2 — deployed (2026-12-17)

Deployed on the operator's explicit "Gas deploy vault v2" (2026-12-17 21:49 WIB)
after the preview in `VAULT_V2_DEPLOY_PREVIEW.md`. **Top-up / public
deposits are NOT open; external audit of v2 is the gate.**

- Chain: Robinhood Chain mainnet **4663**
- Vault v2: **`0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248`**
- Deploy tx: `0xca02b2d1c94b008c169db927780339810a97920cc90c2deae865c8e679901387`
  (block 140388940, status 1, gasUsed 2,350,659, cost 0.000047196531402 ETH, value 0)
- Constructor: USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`,
  owner Velta Safe `0xf128e7c11ac38a718b5f404803ae0f937824bc4d`,
  operator `0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6`
- Initcode sha256 verified before signing:
  `d18ba514d1c7274864226730976b8899b4807e7d351aeb6c6b776cbc94f496cd`
- Read-backs: owner/operator/underlying as above, dailyCapPerUser
  2,000,000 (2 USDG/day per user), killSwitch false, all balances 0.
- Source verification: **Sourcify exact_match** (creation + runtime).
- Operator ETH after deploy: 0.000874661117336219 ETH.
- Dashboard/indexer/reserves monitor pinned to v2; v1 stays as-is with
  its 0.004 USDG operatorBalance. No fee, forever.

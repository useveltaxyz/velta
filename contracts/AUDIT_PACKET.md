# VeltaVaultV2 — external audit packet (updated 2026-12-17, v2 deployed)

**Audit target is now VeltaVaultV2.** Deployed 2026-12-17 on the operator's
"Gas deploy vault v2" after the preview in `VAULT_V2_DEPLOY_PREVIEW.md`.
**Public top-up remains closed pending this external audit; no money is
being accepted and Velta takes no fee.**

- Vault v2: `0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248`, chain 4663
- Deploy tx: `0xca02b2d1c94b008c169db927780339810a97920cc90c2deae865c8e679901387`
  (block 140388940, gasUsed 2,350,659)
- Source: `contracts/src/VeltaVaultV2.sol`, Sourcify exact_match
  (creation + runtime)
- Constructor: USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`,
  owner Velta Safe `0xf128e7c11ac38a718b5f404803ae0f937824bc4d`,
  operator `0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6`
- Fixes vs v1: per-user daily cap default 2 USDG/day (fresh keyIds
  cannot bypass), user-set operator allowance default 0 decremented
  gross, 1-hour hold expiry with permissionless `reclaimExpired`,
  kill switch blocks only deposit + preCharge, instant
  `revokeOperator`, `cancelWithdrawNonce`, EIP-712 domain version "2".
- Remaining trust: within a user's allowance and the daily cap the
  operator can settle a hold with no on-chain proof a call happened.
  v2 bounds loss; it does not verify billing honesty. Not
  non-custodial, not trustless, owner Safe structure not asserted.
- Internal evidence to re-run, not a review: forge 60/60 incl.
  fuzz/invariant + High regression tests, anvil full flow
  (`VAULT_V2_DEPLOY_PREVIEW.md`).
- v1 (`0xa016fA5B0b2C139fBC5405d0D90138B1b5d98Af6`) stays deployed
  as-is; the v1 packet below is retained as history and threat model.
  Dashboard/indexer/reserves monitor are pinned to v2.

---

# VeltaVault — external audit packet (prepared 2026-12-17)

**This packet is audit preparation by the team that wrote the code. It is
not an audit, not an external review, and must never be described as one.**
It exists so an independent auditor can start from the real deployed
contract, the real trust model, and the findings we already know about —
including the ones that argue against opening public deposits on this
contract at all.

Operator test flow proven on-chain 2026-12-17 (deposit → preCharge →
settle → record → withdraw). Public top-up remains closed pending external
audit; no money is being accepted and Velta takes no fee. No replacement
contract has been deployed, and none should be until the decision in
§9 is made explicitly.

Plain-language summary of the trust model, because everything else follows
from it: **the deployed vault is operator-custodial in effect.** The
operator can move user balances into holds and settle them into
`operatorBalance`, the per-key daily cap does not bound that power (see
H1), and the owner can withdraw `operatorBalance` and can install itself
as operator. Do not describe this contract as non-custodial, cap-bounded,
or protected by a multisig. None of those claims is made anywhere in this
packet, and none should be made in public copy.

---

## 1. Scope

### In scope

| Component | Location | State |
|---|---|---|
| `VeltaVault` (deployed, immutable, no proxy) | `contracts/src/VeltaVault.sol` | Live on Robinhood Chain 4663, §2 |
| Vault read path (indexer + public API) | `lib/vault-indexer.js`, `app/api/vault/route.js`, `app/vault/` | Live, read-only, hardened §7 |
| Status reporting | `lib/policy.js` `configStatus`, `app/status/status-logic.js`, `app/api/status/route.js` | Live; billing/x402 flags derive from config + wiring, both false |
| Billing flow code (pre-charge → execute → settle/refund) | `lib/vault-ledger.js` `runMeteredCall` | **Not wired to any route, no signer.** Pre-enable review only (§8) |
| x402 challenge/proof code | `lib/vault-ledger.js`, `lib/payments-x402.js`, `app/api/v1/x402/route.js` | Fail-closed, structural validation only, no settlement (§8) |

### Out of scope (not deployed / not part of this decision)

- `contracts/src/VCredit.sol` and `contracts/src/ReceiptAnchor.sol` —
  local, tested, **not deployed**; internal notes in `AUDIT_NOTES.md`.
- Marketplace code, free-tier completions, BYOK proxy, read-only tools —
  live, but they move no vault money. The only overlap an auditor should
  check is signer isolation (§8, H6): no operator key exists in the web
  deployment today, and it must stay that way.
- Legal/regulatory analysis (custody, money transmission, consumer
  terms). Named as a pre-enable gate (§8), not answered here.

## 2. Deployed contract and addresses (Robinhood Chain, chainId 4663)

| Role | Address |
|---|---|
| VeltaVault | `0xa016fA5B0b2C139fBC5405d0D90138B1b5d98Af6` |
| Underlying (USDG, 6 decimals) | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` |
| Owner ("Velta Safe") | `0xf128e7c11ac38a718b5f404803ae0f937824bc4d` |
| Operator / deployer | `0xE781Ce8577FccE85092C8F324FC071E0d169Fcb6` |

- Deploy tx:
  `0xcbff7a8f1c76aaaf147a5bfda05ad259699d0bb1e85d8ecdc1ec7302a7081cc3`
  (block 140351888; constructor `VeltaVault(underlying, owner, operator)`;
  detail in `VAULT_DEPLOYED.md`).
- Source verification: Sourcify exact_match (job
  `2e73afdf-80f6-47ff-ae25-8eff68bc1b69`, recorded in
  `VAULT_DEPLOYED.md`). Auditor: re-verify bytecode ↔ source and
  constructor arguments independently; do not take this line on trust.
- No proxy, no upgrade path, no fee parameter anywhere in the contract.
  Findings against this contract therefore cannot be patched in place —
  only mitigated operationally, disclosed, or fixed by a redeploy.
- Owner custody/threshold is **not asserted in this packet**. The auditor
  should verify the owner account's actual control structure on-chain and
  treat "Safe" as a name, not as a security property.

## 3. Operator test flow (2026-12-17, operator's own funds)

| Step | Amount (USDG) | Tx |
|---|---|---|
| approve | — (verify amount from tx) | `0x678e37269a50637a0d924a750f78a3f92ee931f6098e2c4d509d51002277eba9` |
| deposit | 0.5 | `0x0ccc11897e9da6ec93fbe7ff16efa336842912197afea10fcef9fd52abd992d3` |
| preCharge | 0.01 | `0xd313576fb6d8935d9ec0337a3f387acc601ea46b0256c83c26b1972512577e17` |
| settle (+ record) | 0.004 cost | `0x0e60ebd11437c8976ac9842781917a6d7d84c128866410646fe53a2be7e1c279` |
| withdraw | 0.496 | `0xf0089a249adb89ef44fc1ccb947a4c6b0c1c2fabc7338ad43331b9bb8b226f51` |

Arithmetic: 0.5 deposited − 0.004 settled cost = 0.496 withdrawn; the
0.006 pre-charge remainder was refunded at settle. Residual state read
live from `/api/vault` on 2026-12-17 after the flow:
`totalBalances = 0`, `totalHeld = 0`, `operatorBalance = 4000` atomic
(0.004 USDG, the settled test cost), `reserves = 4000`,
`dailyCapPerKey = 10000000` (10 USDG), `killSwitch = false`.
Auditor: confirm the `CallRecorded` event location (settle tx) and every
amount from chain data, not from this table.

This flow proves the mechanics work end-to-end with the operator's own
money. It proves nothing about safety for third-party deposits.

## 4. How the contract works (auditor orientation)

- `deposit(amount)` / `withdraw(amount)`: user moves USDG in/out of an
  internal ledger balance. `withdrawWithSig(...)`: EIP-712 signed
  withdrawal (nonce + deadline), emits **both** `Withdraw` and
  `WithdrawWithSig` for one movement (indexers must count `Withdraw`
  only — see server H2, §7).
- `preCharge(user, keyId, amount, callId)` (operator only): moves
  `amount` from the user's balance into a hold, subject to a per-`keyId`
  daily cap (`dailyCapPerKey`, default 10 USDG). `keyId` is an arbitrary
  `bytes32` supplied by the operator — it is **not bound on-chain to the
  user, to an account, or to any authorization the user signed**.
- `settle(callId, actualCost, modelHash, promptHash)` (operator only):
  converts part of the hold into `operatorBalance`, refunds the rest,
  emits `Settled` + `CallRecorded`. `refund(callId)` (operator only)
  returns the whole hold.
- `withdrawOperator(to, amount)` (owner only): pays out
  `operatorBalance` to any address, any amount up to the balance, no
  timelock, no limit.
- Owner powers: kill switch (never blocks withdraw/refund), daily cap
  setting, two-step owner transfer, two-step operator rotation
  (propose + accept; the incumbent keeps full power until acceptance).
- Invariant the code is built around:
  `reserves >= totalBalances + totalHeld + operatorBalance`.
  Internal suite: `forge test` 32/32 including fuzz/invariant
  (`AUDIT_NOTES.md`). Internal tests are evidence to re-run, not a
  substitute for review.

## 5. Threat model

Actors: **user** (depositor), **operator** (hot key, runs billing),
**owner** (cold-ish key/Safe, admin), **USDG issuer** (proxy token:
freeze/pause/upgrade/depeg are outside Velta's control), **server**
(web deployment; today holds no operator key), **RPC/indexer** (public
read path), **external attacker** (no keys).

Assumptions an auditor should challenge:

1. Operator key compromise or malice is a *when*, not an *if*, for a hot
   key — what exactly can it take, how fast, and what stops it? (H1:
   effectively everything, at cap-per-fresh-keyId speed, which is no
   bound at all.)
2. Owner key compromise is total: owner → operator → drain via
   preCharge/settle, or directly via `withdrawOperator` after settling.
3. Operator key *loss* strands every open hold forever (H2) — user
   balances not in holds remain withdrawable, held amounts do not.
4. A signed withdrawal authorization, once issued, stays valid until its
   deadline/nonce is consumed; the user cannot invalidate it (Medium).
5. USDG issuer action (freeze of the vault address, pause, upgrade,
   depeg) can trap or devalue everything; the vault has no escape hatch.
6. The server must never be able to invent billing events: today
   `runMeteredCall` is unwired and signerless, which is the only reason
   server compromise cannot move vault funds. Wiring it changes the
   threat model completely (§8).

Out of scope for the contract but in scope for the launch decision:
phishing of depositors, fake "Velta vault" contracts (mitigated only by
publishing the one pinned address), and support/incident response when
(not if) a user disputes a charge.

## 6. Contract findings (known, documented, not fixed on-chain)

No Critical and no unprivileged-theft path was found in internal review:
an attacker with no keys cannot take another user's balance. The serious
findings are all about privileged power. Severity is stated for the
*public-deposits* scenario; with only operator funds in the vault, impact
today is limited to the 0.004 USDG residual.

| ID | Sev | Finding | Status |
|---|---|---|---|
| C-H1 | **High** | **Operator is custodial in effect.** `preCharge`'s `keyId` is unbound: the operator can mint fresh `keyId`s at will, so the per-key daily cap bounds nothing. Operator can pre-charge any user's full balance (in cap-sized slices under fresh keyIds) and settle it into `operatorBalance` with no on-chain proof a call happened; owner then withdraws via `withdrawOperator`. Owner can also become operator (propose + accept from an owner-controlled address). The cap is an accounting label, not a security bound. | Accepted/documented. Cannot fix in place (immutable). Gate: §9 decision before any public deposit. Never claim cap-bounded or non-custodial. |
| C-H2 | **High** | **Holds have no expiry and no user reclaim.** If the operator key is lost (or the operator simply stops), every open hold is stranded permanently; only the operator can settle/refund. | Accepted/documented. Operational mitigation only (key backup/rotation runbook) until a redeploy adds hold expiry/user reclaim. |
| C-M1 | Medium | Stale signed withdrawals: EIP-712 `withdrawWithSig` has nonce + deadline but no nonce-invalidation/cancel function; a leaked or regretted signature is live until deadline or use. | Documented. Short deadlines operationally; fix needs redeploy. |
| C-M2 | Medium | USDG issuer risk: underlying is an issuer-controlled proxy — freeze/pause/upgrade/depeg can trap or impair all balances; no alternative-asset or escape path. | Documented, inherent to USDG. Disclosure item. |
| C-M3 | Medium | Operator rotation has no instant revoke: two-step propose/accept means a compromised incumbent operator keeps full power until the successor accepts; there is no owner "freeze operator now" switch (kill switch scope should be verified by the auditor against preCharge/settle). | Documented. Incident runbook must assume rotation is slow. |
| C-M4 | Medium | `withdrawOperator` is unrestricted: any recipient, full `operatorBalance`, no timelock/limit/allowlist. Combined with C-H1 it is the exit door for converted user funds. | Documented. Fix (timelock/limit/allowlist) needs redeploy. |

## 7. Server findings — fixed in this audit-prep pass (2026-12-17)

Live read path only; no signer wired, no route added, flags stay false.

| ID | Sev | Finding | Fix |
|---|---|---|---|
| S-H1 | High | `GET /api/vault` unauthenticated and unbounded: every hit triggered a full-history `eth_getLogs` scan + state reads against a public RPC. | Per-IP rate limit (60/min); 30s in-process cache of state+logs with in-flight coalescing (failures never cached); RPC timeout (8s) + response byte cap (2 MiB); `eth_getLogs` chunked by 100k blocks with chunk/log ceilings that fail closed instead of returning partial history; history returned capped at latest 100 events (`historyTotal`/`historyTruncated` reported, totals still full-history). |
| S-H2 | High | Indexer double-counted signed withdrawals: contract emits `Withdraw` + `WithdrawWithSig` for one movement and both were subtracted. | Count `Withdraw` only; `WithdrawWithSig` is history-only. Regression test with both events in one tx. |
| S-M1 | Medium | `decodeVaultLog` did not verify the emitting contract; a look-alike contract with identical topics could poison totals if its logs ever entered the set. | Logs whose `address` is not exactly the pinned deployed vault decode to null. Tests for wrong/missing address. |
| S-M2 | Medium | Vault address was env-overridable with silent fallback on invalid values; RPC URL accepted any scheme. | Address pinned: env unset or exactly the deployed vault, anything else throws (fail closed, no request made). RPC URL https-only except http loopback; credential-bearing URLs refused. |
| S-L1 | Low | Error leakage: RPC error text was echoed in API responses. | All RPC/config failures are generic (`vault RPC request failed`, API: "Vault data is temporarily unavailable."); provider text and URLs never reach callers. Test asserts no leakage. |
| S-L2 | Low | Status hardcoded `billingEnabled: false` / `x402Enabled: false` in the vault route — a statement that would keep "lying" after wiring, and hid the configured-but-unwired state. | Flags derive from config: `configStatus` computes `vaultBillingConfigured`/`x402Configured` from env (exact `=1` flags + pinned vault address + required names present, values never echoed) AND `billingEnabled = configured && VAULT_SIGNING_WIRED`, `x402Enabled = configured && X402_SETTLEMENT_WIRED`. Both wiring constants are `false` in code, so both flags stay false until wiring lands as a reviewed code change. `/api/status` features gained `vault_billing`/`x402` from the same derivation. |

Tests: `tests/vault-indexer.test.js` (double-count, address pinning,
chunking, byte cap, cache, history cap, generic errors),
`tests/shell.test.js` (derived flags, configured≠enabled, no secret echo),
`tests/positioning.test.js` (uniform public copy). Full suite must pass
before deploy; see §10.

## 8. Pre-enable gates — NOT fixed, must close before public deposits/billing/x402

These are blockers, not backlog. `runMeteredCall` must not be wired to a
route, no signer may be installed, and x402 must not settle until each
gate is closed and re-reviewed. None was "fixed" in this pass beyond
documentation, deliberately: partial wiring would be worse than none.

| ID | Sev | Gate |
|---|---|---|
| P-H3 | High | **Authorization binding.** A metered call must prove the caller owns the account/key being charged and that the charged vault `user` + `keyId` belong to that account. Today the flow takes `user`/`keyId` as parameters; wired naively, any authenticated caller could charge any depositor. Needs signed user intent or server-side account↔wallet↔key binding with per-account caps (see P-M4), reviewed end-to-end. |
| P-H4 | High | **Receipt proof.** x402/vault proofs are structural only (`signatureVerified: false`, `settleable: false`). Before crediting anything: verify signature, EIP-712 domain (USDG `version()` reverts on 4663 — domain must come from verified issuer data, never guessed), on-chain receipt (log address = pinned vault, topic, callId, amount, payer), confirmation depth and reorg handling. |
| P-H5 | High | **Durable journal.** Pre-charge/settle/refund needs a persistent, idempotent state machine (DB journal written before broadcast, crash recovery, reconciliation against chain events, alerting on divergence). In-memory trackers are floors for tests, not accounting. Double-charge and lost-settle cases must be provably impossible or recoverable. |
| P-H6 | High | **Signer isolation.** Operator key must not live in the web deployment env. Isolated signer service/KMS/HSM, least-privilege policy (function/amount/rate limits enforced signer-side), rotation + instant-revoke runbook (mind C-M3), compromise playbook that assumes C-H1 impact. |
| P-M3 | Medium | **x402 nonce/replay store.** Persistent nonce store with expiry and atomic consume; challenge binding to resource/amount/payee; replay across instances must be impossible. |
| P-M4 | Medium | **Authoritative caps.** Contract cap is bypassable via fresh keyIds (C-H1), so caps must be enforced server-side per account/user (not per keyId): per-call, per-day, global velocity/TVL ceilings, and a hard stop that does not depend on the operator key behaving. |
| P-M5 | Medium | **Monitoring & reconciliation.** Independent indexer vs server journal vs contract state, alerting on operatorBalance movements, holds aging past a threshold (C-H2 early warning), kill-switch and rotation events. |
| P-M6 | Medium | **Legal, disclosure, support.** Custody/money-transmission analysis for holding user USDG, terms that disclose operator-custodial reality (C-H1) in plain language, dispute/refund policy, incident communications, and a named support channel. Public copy must never claim non-custodial, cap-bounded, audited, or multisig-protected unless each is literally true and evidenced. |

Plus the standing gates: external audit report with findings addressed
(§9), a small-value pilot with explicit per-transaction operator
confirmation, and an explicit enable decision by the operator naming amounts,
caps, and the exact contract address. Env flags alone never enable
anything (S-L2).

## 9. Decision the external audit must inform

Three honest options; this packet does not pre-decide:

1. **Audit as-is, open with disclosure.** Accept C-H1/C-H2 as the product:
   operator-custodial balance, disclosed as such, with P-H3…P-M6 closed
   and operational mitigations (signer isolation, caps, monitoring).
   Cheapest, weakest user protection.
2. **Redeploy a fixed v2 before public deposits.** User-bound spending
   authorization (signed intents / session keys with per-user cap +
   expiry enforced on-chain), hold expiry + user reclaim, nonce
   invalidation, instant operator revoke, restricted `withdrawOperator`.
   Then audit v2. The current contract stays a proven test deployment.
3. **Keep public top-up closed.** Free tier + BYOK continue; vault remains
   operator-only. No audit spend until the product decision is made.

Questions for the auditor, explicitly:

- Is there any unprivileged path to user funds we missed (reentrancy via
  USDG callbacks, signed-withdraw replay across chains/forks, domain
  separator handling, allowance/measured-delta edges on deposit)?
- Does `reserves >= totalLiabilities` hold under fee-on-transfer,
  rebasing, pausing, or lying-underlying behavior? What breaks first?
- Kill switch scope: exactly which functions does it block, and can it be
  used to trap user funds or only to stop new holds?
- Daily-cap accounting: reset boundary, timezone/block-time dependence,
  overflow at `MAX_DAILY_CAP_PER_KEY`, cap changes mid-day.
- `settle` with `actualCost > held`, double-settle, settle-after-refund,
  callId reuse across users — all revert paths verified?
- Event completeness: can an indexer reconstruct every balance from
  events alone (including `OperatorWithdrawn`, cap/kill-switch changes)?
  Any state change without an event?
- Gas/DoS: unbounded loops, griefing via dust deposits/holds, block-gas
  limits on Robinhood Chain for batch operations we might add.
- Owner/operator current state on-chain vs §2, and the owner account's
  real control structure.
- For option 2: review the v2 design deltas above before code is written,
  not after.

## 10. Evidence and reproduction

- Contract source + tests: `contracts/src/VeltaVault.sol`,
  `contracts/test/VeltaVault.t.sol` (`forge test`, internal 32/32).
- Deployment record: `contracts/VAULT_DEPLOYED.md`;
  pre-deploy preview: `contracts/VAULT_DEPLOY_PREVIEW.md`;
  internal review notes: `contracts/AUDIT_NOTES.md` (self-review, §6
  findings originate there and in the 2026-12-17 audit-prep review).
- Server: `lib/vault-indexer.js`, `lib/vault-ledger.js`, `lib/policy.js`,
  `app/api/vault/route.js`; tests `tests/vault-indexer.test.js`,
  `tests/vault-ledger.test.js`, `tests/shell.test.js`,
  `tests/positioning.test.js` (`npm test`).
- Live read-only checks: `GET /api/vault`, `GET /api/status`, `/vault`,
  `/status` on https://www.usevelta.xyz — flags
  `topUpOpen/depositsOpen/billingEnabled/x402Enabled` all false, fee 0.
- No on-chain transaction was sent as part of this audit-prep pass.

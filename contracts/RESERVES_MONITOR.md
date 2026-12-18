# Velta vault reserves monitor — daily check packet

Order (the operator, 2026-12-17): monitor reserves vs totalBalances every day;
any shortfall, freeze immediately.

## What runs

`node ~/workspace/velta-v2/scripts/vault-reserves-monitor.mjs`
(read-only, no keys, no broadcast; logic `lib/vault-monitor.js`, state
via `lib/vault-indexer.js` eth_call reads on Robinhood Chain 4663).

Invariant checked, stronger than reserves-vs-balances alone:

```
reserves >= totalBalances + totalHeld + operatorBalance   (totalLiabilities)
```

- Exit 0, JSON line: covered (exact or surplus; surplus = plain-transfer
  USDG stuck by design, reported, not an emergency).
- Exit 2, CRITICAL: shortfall of even 1 atomic unit. Alert the operator
  immediately with the JSON line.
- Exit 1: RPC/read error — reserves unverified, also alert; silence is
  never treated as ok.

Verified live 2026-12-17: reserves 4000 = operatorBalance 4000,
totalBalances 0, totalHeld 0 → exact, exit 0.

## Freeze honesty (important)

`setKillSwitch(bool)` is **owner-only** (Velta Safe
`0xf128e7c11ac38a718b5f404803ae0f937824bc4d`). The operator hot key
cannot freeze, and this monitor holds no key at all, so there is **no
automatic freeze**. On a shortfall alert, operator signs via Safe:

| Field | Value |
|---|---|
| To | `0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248` |
| Value | 0 ETH, Operation Call |
| Function | `setKillSwitch(bool)` with `true` |
| Calldata | `0x9213bda70000000000000000000000000000000000000000000000000000000000000001`; decode in Safe UI must read `setKillSwitch(true)` before signing |

Kill switch pauses deposit/preCharge/settle; withdraw and refund stay
open by design, so user money is never trapped. Note for audit: settle
paused means open holds can only exit via refund until un-killed.

If the operator later wants true auto-freeze, that needs a contract change
(operator-guardian pause-deposit-only role) + redeploy + re-audit —
not present in the deployed bytecode. Do not claim it exists.

## Cron instructions (for main agent; not created by this packet)

Create a daily cron (suggested ~09:00 Asia/Jakarta) that:

1. Runs the script above from `~/workspace/velta-v2`.
2. Exit 0: stay silent (log only), unless the operator asks for daily reports.
3. Exit 2: message the operator immediately in main chat with the JSON line,
   the shortfall amount, and the Safe freeze steps above.
4. Exit 1: message the operator that reserves are unverified + the error;
   retry once after a short wait before alerting if RPC-flaky, but
   never report ok on an error.
5. Never sign, broadcast, or edit env from the cron.

# Velta Payments — internal design, NOT a live feature

Status: **logic tested, payments inactive and not enableable from env.**
No public payment route, no deposit address, no money balance, no Stripe
checkout, no operator wallet accepting funds. Never claim payments are live.

Tested pieces: double-entry ledger (`lib/payments.js`), read-only USDG
deposit detection logic (`lib/payments-deposits.js`), x402 challenge and
structural validation only (`lib/payments-x402.js`, always
`signatureVerified: false, settleable: false`), disabled Stripe stub
(`lib/payments-stripe.js`), and a draft Postgres schema
(`lib/payments-schema.sql`) that has never been executed.

Fee is **0 forever**; any non-zero `feeBps` is rejected in code. Transfer
caps, payout minimums, confirmation counts and earnings holds are undecided
placeholders, not policy.

Not proven: cross-instance concurrency, deposit attribution to users, x402
settlement, Stripe, a real marketplace, and the legal/operator, KYC/AML,
refund and audit requirements for custodial balances. Public top-up stays
closed pending external audit; no money is being accepted.

// Stripe adapter — DISABLED STUB, on purpose.
//
// Velta has no Stripe account, no keys, no operator/legal entity, no refund
// or chargeback policy, and no server accounts to credit (item 1 was not
// chosen). Writing a "real" adapter against an account that does not exist
// would be untestable guesswork, and card payments for AI credits bring
// chargeback-fraud and KYC/AML obligations the operator has not accepted.
//
// So this file only pins the shape a future adapter must have and refuses
// every call. It reads no environment variables, imports no SDK, makes no
// network calls, and no env var can enable it. See PAYMENTS.md for what must
// exist first (operator entity, Stripe account in the operator's name, webhook
// signature verification, idempotency keys mapped to the ledger, refund /
// dispute handling that debits credits, tax handling).
export const STRIPE_ENABLED = false;

function disabled() {
  const e = new Error('Stripe payments are disabled: no Stripe account, operator entity or legal review exists');
  e.status = 503; e.code = 'stripe_disabled';
  return e;
}

export const stripeAdapter = Object.freeze({
  enabled: STRIPE_ENABLED,
  createCheckoutSession() { throw disabled(); },
  handleWebhook() { throw disabled(); },
  refund() { throw disabled(); },
  createPayout() { throw disabled(); },
});

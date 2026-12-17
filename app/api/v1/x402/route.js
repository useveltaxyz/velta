// x402 challenge endpoint — operator TEST mode only, public off.
//
// Default (any gate missing): 403 x402_disabled. Test mode requires
// VELTA_X402_ENABLED=1 + VELTA_X402_TEST_ENABLED=1 + pinned v2 vault +
// operator on VELTA_VAULT_ALLOWLIST + verified domain extra (see
// lib/vault-ledger.js x402Config and lib/vault-billing.js
// x402TestConfig). Challenge: 402 + PAYMENT-REQUIRED (vault payTo, USDG
// asset, eip155:4663, amount). A structurally valid proof from the
// operator payer settles only through the vault ledger test path
// (durable nonce consume + journal + staticCall simulation, no
// broadcast, signature unverified) and only for the signed-in operator
// account whose bound wallet is the payer; otherwise plain 402.
// Relative imports (not @/) so node --test can import this route directly.
import { handleX402Request } from '../../../../lib/vault-ledger.js';
import { clientIp } from '../../../../lib/tools-common.js';

export const dynamic = 'force-dynamic';

async function testSettler(req) {
  // Lazily wired only when a proof arrives; any failure leaves the
  // handler in plain-402 validation mode (fail closed).
  try {
    const [{ db, requireUser, isOperator }, billing] = await Promise.all([
      import('../../../../lib/core.js'),
      import('../../../../lib/vault-billing.js'),
    ]);
    if (!billing.x402TestConfig(process.env).enabled) return {};
    const user = await requireUser(req);
    if (!isOperator(user.email)) return {};
    const q = await db();
    const [key] = await q`SELECT * FROM api_keys WHERE user_id=${user.id}
      AND status='active' ORDER BY created_at LIMIT 1`;
    if (!key) return {};
    const query = (text, params) => q.query(text, params);
    const nonceStore = billing.createDbNonceStore(query);
    const journal = billing.createDbJournal(query);
    return {
      nonceStore,
      settleTestPayment: ({ payer, nonce, amountMicro, validBefore }) =>
        billing.settleX402TestPayment({
          account: user, apiKey: key, payer, nonce, amountMicro, validBefore,
          env: process.env, journal, nonceStore,
        }),
    };
  } catch {
    return {};
  }
}

async function handle(req) {
  try {
    const hasProof = req.headers.get('payment-signature') || req.headers.get('x-payment');
    const injected = hasProof ? await testSettler(req) : {};
    const r = await handleX402Request(req, process.env, {
      rateLimitKey: clientIp(req), ...injected,
    });
    return Response.json(r.body, { status: r.status, headers: r.headers });
  } catch {
    return Response.json(
      { error: { code: 'server_error', message: 'Something went wrong' } },
      { status: 500 },
    );
  }
}

export async function GET(req) { return handle(req); }
export async function POST(req) { return handle(req); }

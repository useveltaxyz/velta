// Vault billing OPERATOR TEST endpoint — fail-closed, simulation only.
//
// GET: test-mode config status (gate reasons, no secrets, public flags
// false). POST: signed-in operator account only, wallet bound to the
// account must be the operator test wallet on the allowlist, api key
// must belong to the account. Runs journal -> allowance/cap checks ->
// preCharge staticCall simulation -> declared-actual test execute ->
// settle shadow simulation (lib/vault-billing.js). Nothing broadcasts,
// no operator key exists in this deployment, public billing/top-up stay
// closed pending the external audit flag.
import { db, fail, httpErr, isOperator, readJson, requireUser } from '../../../../lib/core.js';
import {
  billingTestConfig, createDbJournal, runVaultBillingTest, OPERATOR_ADDRESS,
} from '../../../../lib/vault-billing.js';

export const dynamic = 'force-dynamic';

export async function GET() {
  const cfg = billingTestConfig(process.env);
  return Response.json({
    mode: cfg.mode, enabled: cfg.enabled, reasons: cfg.reasons,
    chainId: cfg.chainId, vaultAddress: cfg.vaultAddress,
    asset: cfg.asset, operatorAddress: cfg.operatorAddress,
    broadcastEnabled: cfg.broadcastEnabled,
    publicBillingEnabled: false, topupsEnabled: false, fee: 0,
    note: 'Operator test mode only: staticCall simulation + durable journal. Public billing and top-ups remain closed pending external audit; no money is being accepted and Velta takes no fee.',
  });
}

export async function POST(req) {
  try {
    const cfg = billingTestConfig(process.env);
    if (!cfg.enabled) {
      throw httpErr(403, 'vault_billing_test_disabled',
        `Velta vault billing test mode is disabled (${cfg.reasons.join(', ')})`);
    }
    const user = await requireUser(req);
    if (!isOperator(user.email)) throw httpErr(403, 'operator_only', 'Operator account only');
    const body = await readJson(req, 16 * 1024);
    for (const k of Object.keys(body)) {
      if (!['keyId', 'estimateMicro', 'actualMicro', 'idempotencyKey', 'model'].includes(k)) {
        throw httpErr(400, 'unsupported_field', `Field ${k} is not supported`);
      }
    }
    if (typeof body.keyId !== 'string' || !body.keyId) {
      throw httpErr(400, 'invalid', 'keyId (your Velta api key id) is required');
    }
    const q = await db();
    const [key] = await q`SELECT * FROM api_keys WHERE id=${body.keyId} AND user_id=${user.id}`;
    if (!key) throw httpErr(403, 'key_binding_mismatch', 'API key does not belong to this account');
    const journal = createDbJournal((text, params) => q.query(text, params));
    const out = await runVaultBillingTest({
      account: user, apiKey: key, wallet: OPERATOR_ADDRESS,
      estimateMicro: body.estimateMicro,
      // Test execute: no model call, declared actual cost only. This
      // proves the billing path, not a paid completion.
      execute: async () => ({ actualMicro: body.actualMicro ?? body.estimateMicro, testExecute: true }),
      env: process.env, journal,
      model: typeof body.model === 'string' ? body.model.slice(0, 120) : 'vault-billing-test',
      prompt: 'vault-billing-test',
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null,
    });
    const { result, preCharge, settle, ...rest } = out;
    return Response.json({ ...rest, preCharge, settle });
  } catch (e) {
    return fail(e);
  }
}

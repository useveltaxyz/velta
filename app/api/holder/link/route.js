import { fail, holderStore, httpErr, readJson, requireUser } from '@/lib/core';
import { applyReading, evaluateHolder, holderConfig, readHolderBalance, recoverPersonalSigner } from '@/lib/holder';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

// Step 2 of linking: verify the signature over the stored message, read the
// $VELTA balance once, and link the wallet. Nothing is moved.
export async function POST(req) {
  try {
    rateLimit(req, 'holder-link', 20);
    const cfg = holderConfig(process.env);
    if (!cfg.enabled) throw httpErr(404, 'holder_tier_disabled', 'The $VELTA holder tier is not switched on');
    const u = await requireUser(req);
    const body = await readJson(req, 4096);
    const nonce = String(body?.nonce || '');
    if (!/^[0-9a-f]{32}$/.test(nonce)) throw httpErr(400, 'invalid_nonce', 'nonce is missing or malformed');
    const store = await holderStore();
    const pending = await store.takeNonce(nonce, u.id);
    if (!pending) throw httpErr(400, 'invalid_nonce', 'This link request expired or was already used; start again');
    const signer = recoverPersonalSigner(pending.message, body?.signature);
    if (signer !== pending.address) throw httpErr(400, 'signature_mismatch', 'The signature is not from the wallet being linked');
    let balance;
    try { balance = await readHolderBalance(pending.address); } catch {
      throw httpErr(503, 'balance_unavailable', 'Could not read the $VELTA balance from Robinhood Chain right now; try again shortly');
    }
    const now = Date.now();
    const row = applyReading({ address: pending.address }, balance, now, cfg);
    let linked;
    try { linked = await store.linkWallet(u.id, row); } catch { linked = false; }
    if (!linked) throw httpErr(409, 'wallet_in_use', 'This wallet is already linked to another Velta account');
    return Response.json({ address: row.address, balance_tokens: row.balance, ...evaluateHolder(row, now, cfg) });
  } catch (e) { return fail(e); }
}

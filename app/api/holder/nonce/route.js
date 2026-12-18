import { fail, holderStore, httpErr, readJson, requireUser } from '@/lib/core';
import { holderConfig, linkMessage, newNonce, normalizeAddress, NONCE_TTL_SECONDS } from '@/lib/holder';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

// Step 1 of linking: returns the exact message to sign. Signing it sends no
// transaction and costs no gas.
export async function POST(req) {
  try {
    rateLimit(req, 'holder-nonce', 20);
    if (!holderConfig(process.env).enabled) throw httpErr(404, 'holder_tier_disabled', 'The $VELTA holder tier is not switched on');
    const u = await requireUser(req);
    const body = await readJson(req, 2048);
    const address = normalizeAddress(body?.address);
    const nonce = newNonce();
    const message = linkMessage({ address, userId: u.id, nonce, issuedAt: new Date().toISOString() });
    await (await holderStore()).putNonce({ nonce, userId: u.id, address, message, ttlSeconds: NONCE_TTL_SECONDS });
    return Response.json({ nonce, message, expires_in: NONCE_TTL_SECONDS });
  } catch (e) { return fail(e); }
}

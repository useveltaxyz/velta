import { balanceFor, fail, httpErr, keyFromAuth, requireUser, sessionUid } from '@/lib/core';
export const dynamic = 'force-dynamic';

// GET /api/balance — session cookie or Velta API key (Bearer vk_...).
// Reports the test-credit balance exactly as the ledger holds it:
// available (spendable), reserved (held by in-flight calls), spent today,
// caps, fee 0. There are no money balances or top-ups: Velta pays for every call.
export async function GET(req) {
  try {
    let user;
    if (/^Bearer\s+vk_/i.test(req.headers.get('authorization') || '')) {
      ({ user } = await keyFromAuth(req));
    } else if (await sessionUid()) {
      user = await requireUser(req);
    } else {
      throw httpErr(401, 'unauthorized', 'Sign in or send your Velta key as: Authorization: Bearer <key>');
    }
    return Response.json({ balance: await balanceFor(user) });
  } catch (e) { return fail(e); }
}

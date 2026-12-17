import { clearSession, fail, httpErr, sameOrigin } from '@/lib/core';

// POST only, same-origin only: a link on another site must not be able to
// sign anyone out. The session row is revoked server-side, so the cookie
// is dead even if a copy of it survives somewhere.
export async function POST(req) {
  try {
    if (!sameOrigin(req)) throw httpErr(403, 'bad_origin', 'Cross-site request refused');
    await clearSession();
    return Response.json({ ok: true });
  } catch (e) { return fail(e); }
}

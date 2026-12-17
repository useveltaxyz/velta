import { requireUser, db, fail, readJson, httpErr, isOperator, revokeSessions } from '@/lib/core';

// Operator-only account brake. Pausing stops every model call for the
// account inside velta_reserve (account keys, agents and sub-agents alike)
// while leaving the console readable; sign_out_all additionally revokes
// every server-side session. The global version of this is the
// VELTA_KILL_SWITCH env, which needs no database and no sign-in.
export async function POST(req) {
  try {
    const operator = await requireUser(req);
    if (!isOperator(operator.email)) throw httpErr(403, 'operator_only', 'Only the Velta operator can pause an account');
    const b = await readJson(req, 4096);
    const email = String(b.email || '').trim().toLowerCase();
    if (!['active', 'paused'].includes(b.status) && !b.sign_out_all) {
      throw httpErr(400, 'bad_status', 'status must be active or paused');
    }
    const q = await db();
    const [u] = await q`SELECT id,status FROM users WHERE lower(email)=${email}`;
    if (!u) throw httpErr(404, 'user_not_found', 'No account with that email has signed in');
    if (b.status) await q`UPDATE users SET status=${b.status} WHERE id=${u.id}`;
    if (b.sign_out_all) await revokeSessions(u.id);
    return Response.json({ ok: true, email, status: b.status || u.status, sessions_revoked: !!b.sign_out_all });
  } catch (e) { return fail(e); }
}

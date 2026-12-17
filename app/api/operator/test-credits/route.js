import { requireUser, db, fail, readJson, creditOnce, httpErr, isOperator } from '@/lib/core';
import { HARD, usdToMicro } from '@/lib/policy';
// Operator-only TEST credits (simulation only): non-cash, no cash value,
// cannot be bought, transferred between accounts or cashed out. This is the
// only way a balance increases while top-ups/money balances are fail-closed.
export async function POST(req) {
  try {
    const operator = await requireUser(req);
    if (!isOperator(operator.email)) throw httpErr(403, 'operator_only', 'Only the Velta operator can issue credits');
    const b = await readJson(req, 4096);
    const email = String(b.email || '').trim().toLowerCase();
    const micro = usdToMicro(b.amount, { maxMicro: HARD.maxGrantMicro, field: 'amount' });
    const reference = String(b.reference || '').trim();
    if (!/^[A-Za-z0-9._:-]{8,120}$/.test(reference)) throw httpErr(400, 'bad_reference', 'A unique reference of 8 to 120 safe characters is required');
    const q = await db();
    const [u] = await q`SELECT id FROM users WHERE lower(email)=${email}`;
    if (!u) throw httpErr(404, 'user_not_found', 'That user must sign in once first');
    const credited = await creditOnce(u.id, micro, 'test_credit', 'Operator-issued test credits (no cash value)', 'credit:' + reference);
    if (!credited) throw httpErr(409, 'already_credited', 'That credit reference was already used');
    return Response.json({ ok: true, email, amount: micro / 1e6, kind: 'test_credits_no_cash_value', fee: 0 });
  } catch (e) { return fail(e); }
}

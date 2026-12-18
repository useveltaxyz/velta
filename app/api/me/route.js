import { balanceFor, requireUser, db, fail, status, fromMicro, sessionUid, isOperator, holderStore } from '@/lib/core';
import { holderConfig, holderDailyLimit } from '@/lib/holder';
import { FREE_LIMITS } from '@/lib/policy';
export const dynamic = 'force-dynamic';
const m = (x) => (x == null ? null : fromMicro(x));
// No session (including: accounts not configured at all) returns only the
// public config booleans, so /app can say exactly what is missing instead
// of showing a sign-in button that cannot work.
export async function GET(req) {
  try {
    if (!(await sessionUid())) return Response.json({ user: null, config: status() });
    const u = await requireUser(req), q = await db();
    const [keys, agents, ledger, receipts, days, [me]] = await Promise.all([
      q`SELECT id,name,prefix,agent_id,cap,daily_cap,spent,reserved,calls,status,expires_at,revoked_at,last_used,created_at,
          CASE WHEN daily_date=(now() AT TIME ZONE 'UTC')::date THEN daily_used ELSE 0 END AS today_used
        FROM api_keys WHERE user_id=${u.id} ORDER BY created_at DESC`,
      q`SELECT *, CASE WHEN daily_date=(now() AT TIME ZONE 'UTC')::date THEN daily_used ELSE 0 END AS today_used
        FROM agents WHERE user_id=${u.id} ORDER BY created_at`,
      q`SELECT kind,description,amount,created_at FROM ledger WHERE user_id=${u.id} ORDER BY created_at DESC LIMIT 100`,
      q`SELECT r.id,r.model,r.tier,r.tokens_in,r.tokens_out,r.cost,r.created_at,a.name AS agent,s.status AS seal_status,s.tx_hash AS seal_tx FROM receipts r LEFT JOIN agents a ON a.id=r.agent_id LEFT JOIN receipt_seals s ON s.id=r.seal_id WHERE r.user_id=${u.id} ORDER BY r.created_at DESC LIMIT 30`,
      q`SELECT to_char(date_trunc('day',created_at AT TIME ZONE 'UTC'),'YYYY-MM-DD') AS d, COALESCE(-SUM(amount),0)::bigint AS s FROM ledger WHERE user_id=${u.id} AND kind='usage' AND created_at > now()-interval '7 days' GROUP BY 1`,
      q`SELECT CASE WHEN daily_date=(now() AT TIME ZONE 'UTC')::date THEN daily_used ELSE 0 END AS today_used FROM users WHERE id=${u.id}`,
    ]);
    const [fq] = await q`SELECT count FROM rate_limits
      WHERE bucket=${'free:user:' + u.id + ':day'}
        AND window_start = to_timestamp(floor(extract(epoch FROM now()) / 86400) * 86400)`;
    return Response.json({
      config: status(),
      balance: await balanceFor(u),
      user: {
        id: u.id, email: u.email, name: u.name, picture: u.picture, balance: m(u.balance),
        status: u.status, isOperator: isOperator(u.email),
        today: m(me?.today_used || 0),
        freeToday: Number(fq?.count || 0), freeDailyLimit: holderConfig(process.env).enabled
          ? await holderDailyLimit(u.id, { store: await holderStore() })
          : FREE_LIMITS.perAccountPerDay,
      },
      keys: keys.map((k) => ({
        ...k, cap: m(k.cap), daily_cap: m(k.daily_cap), spent: m(k.spent),
        reserved: m(k.reserved), today: m(k.today_used), today_used: undefined,
      })),
      agents: agents.map((a) => ({
        id: a.id, name: a.name, num: a.num, budget: m(a.budget), daily_cap: m(a.daily_cap),
        per_pay: m(a.per_pay), status: a.status, spent: m(a.spent), earned: m(a.earned),
        receipts: a.receipts, public: a.public, created_at: a.created_at,
        parent_agent_id: a.parent_agent_id, depth: a.depth, today: m(a.today_used),
        allowed_models: a.allowed_models || null,
      })),
      ledger: ledger.map((l) => ({ ...l, amount: m(l.amount) })),
      receipts: receipts.map((r) => ({ ...r, cost: m(r.cost) })),
      days: Object.fromEntries(days.map((d) => [d.d, fromMicro(d.s)])),
    });
  } catch (e) { return fail(e); }
}

import { fail, holderPoolStore, holderStore, httpErr, requireUser } from '@/lib/core';
import { evaluateHolder, holderConfig, holderDailyLimit } from '@/lib/holder';
import { HOLDER_POOL_NOTE, holderPoolConfig, poolDay } from '@/lib/holder-pool';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

const usd = (micro) => Number(micro || 0) / 1e6;

// Re-reads the caller's balance if it is stale, then reports holder state.
async function freshHolder(userId, cfg) {
  const store = await holderStore();
  await holderDailyLimit(userId, { store }); // rechecks and saves a stale balance
  return evaluateHolder(await store.getHolder(userId), Date.now(), cfg);
}

async function view(userId, { claim = false } = {}) {
  const pool = holderPoolConfig(process.env);
  const cfg = holderConfig(process.env);
  if (!pool.enabled) return { enabled: false, note: HOLDER_POOL_NOTE };
  const day = poolDay();
  const store = await holderPoolStore();
  const state = await freshHolder(userId, cfg);
  let today = await store.getDay(day);
  if (!today && state.active) today = await store.snapshot({ day, poolMicro: pool.poolMicro, holdHours: cfg.holdHours });
  let claimed = false, entitlement = today ? await store.entitlement(day, userId) : { entitled: false, claimed_at: null };
  if (claim) {
    if (!state.active) throw httpErr(403, 'not_a_holder', `Hold at least ${cfg.min.toString()} $VELTA in your linked wallet through the ${cfg.holdHours}-hour holding period to claim.`);
    if (!entitlement.entitled) throw httpErr(409, 'not_in_todays_list', "Today's holder list was fixed at the first claim of the UTC day and your wallet was not on it yet. You are in from tomorrow.");
    if (entitlement.claimed_at) throw httpErr(409, 'already_claimed', 'Already claimed today. The next share opens at 00:00 UTC.');
    claimed = await store.claim(day, userId, today.share);
    if (!claimed) throw httpErr(409, 'already_claimed', 'Already claimed today. The next share opens at 00:00 UTC.');
    entitlement = await store.entitlement(day, userId);
  }
  return {
    enabled: true,
    pool_usd_per_day: usd(pool.poolMicro),
    day: day.toISOString().slice(0, 10),
    today: today ? { holders: today.eligible, share_usd: usd(today.share) } : null,
    you: {
      holder: state.active, reason: state.reason,
      entitled: entitlement.entitled, claimed: !!entitlement.claimed_at,
      ...(claim ? { credited_usd: usd(today.share) } : {}),
    },
    note: HOLDER_POOL_NOTE,
  };
}

// GET  /api/holder/pool  today's equal share and whether you can claim it
// POST /api/holder/pool  claim today's share (once per UTC day)
export async function GET(req) {
  try {
    rateLimit(req, 'holderpool', 30);
    const u = await requireUser(req);
    return Response.json(await view(u.id));
  } catch (e) { return fail(e); }
}

export async function POST(req) {
  try {
    rateLimit(req, 'holderpool-claim', 10);
    const u = await requireUser(req);
    return Response.json(await view(u.id, { claim: true }));
  } catch (e) { return fail(e); }
}

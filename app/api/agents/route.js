import { requireUser, db, fail, rid, httpErr, readJson } from '@/lib/core';
import { agentDepth, HARD, narrowCap, usdToMicro } from '@/lib/policy';
import crypto from 'node:crypto';

// Agents and sub-agents, owner-session only. A sub-agent's budget is carved
// out of its parent's, its daily cap can only narrow its parent's, and
// velta_reserve checks the whole chain plus the account on every call — so
// no agent, at any depth, can spend past a limit set above it.
export async function POST(req) {
  try {
    const u = await requireUser(req), q = await db(), b = await readJson(req, 4096);
    const name = String(b.name || '').trim().replace(/\s+/g, '-').slice(0, 32) || 'agent';
    const [{ n }] = await q`SELECT count(*)::int AS n FROM agents WHERE user_id=${u.id}`;
    if (n >= HARD.maxAgents) throw httpErr(400, 'too_many_agents', `Up to ${HARD.maxAgents} agents per account`);
    let parent = null;
    if (b.parent_agent_id) {
      [parent] = await q`SELECT id,name,daily_cap,depth FROM agents WHERE id=${b.parent_agent_id} AND user_id=${u.id}`;
      if (!parent) throw httpErr(400, 'bad_agent', 'Unknown parent agent');
    }
    const depth = agentDepth(parent);
    const dailyCap = narrowCap(
      usdToMicro(b.daily_cap, { allowZero: true, field: 'daily_cap' }),
      parent?.daily_cap, 'daily_cap');
    const perPay = usdToMicro(b.per_pay, { allowZero: true, field: 'per_pay' });
    const id = 'a_' + rid(10);
    for (let i = 0; i < 5; i++) {
      const num = 100000 + crypto.randomInt(900000);
      try {
        await q`INSERT INTO agents(id,user_id,name,num,daily_cap,per_pay,public,parent_agent_id,depth)
          VALUES(${id},${u.id},${name},${num},${dailyCap},${perPay},false,${parent?.id || null},${depth})`;
        return Response.json({ id, num, depth, parent_agent_id: parent?.id || null });
      } catch (e) { if (!String(e.message).includes('unique')) throw e; }
    }
    throw httpErr(500, 'num_failed', 'Could not assign a number, try again');
  } catch (e) { return fail(e); }
}

// actions: fund, withdraw, status (pause/resume), limits, public
export async function PATCH(req) {
  try {
    const u = await requireUser(req), q = await db(), b = await readJson(req, 4096);
    const [a] = await q`SELECT * FROM agents WHERE id=${b.id} AND user_id=${u.id}`;
    if (!a) throw httpErr(404, 'not_found', 'Unknown agent');
    if (b.action === 'fund' || b.action === 'withdraw') {
      const x = usdToMicro(b.amount, { field: 'amount' });
      const [parent] = a.parent_agent_id
        ? await q`SELECT name FROM agents WHERE id=${a.parent_agent_id} AND user_id=${u.id}` : [];
      const usd = `$${(x / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
      const description = parent
        ? (b.action === 'fund' ? `Allocated ${usd} from ${parent.name} to ${a.name}` : `Returned ${usd} from ${a.name} to ${parent.name}`)
        : (b.action === 'fund' ? `Funded ${a.name}` : `Withdrew from ${a.name}`);
      const [{ r }] = await q`SELECT velta_move_agent_budget(${u.id},${a.id},${x},${b.action},${description}) AS r`;
      if (r === 'insufficient_funds') {
        throw httpErr(402, 'insufficient_funds', b.action === 'fund'
          ? (parent ? `Not enough in the parent agent budget (${parent.name})` : 'Not enough balance')
          : 'Not enough in the agent budget');
      }
      if (r !== 'ok') throw httpErr(404, 'not_found', 'Unknown agent');
    } else if (b.action === 'status') {
      if (!['active', 'paused'].includes(b.status)) throw httpErr(400, 'bad_status', 'status must be active or paused');
      await q`UPDATE agents SET status=${b.status} WHERE id=${a.id} AND user_id=${u.id}`;
    } else if (b.action === 'limits') {
      const [parent] = a.parent_agent_id
        ? await q`SELECT daily_cap FROM agents WHERE id=${a.parent_agent_id} AND user_id=${u.id}` : [];
      const dailyCap = narrowCap(
        usdToMicro(b.daily_cap, { allowZero: true, field: 'daily_cap' }),
        parent?.daily_cap, 'daily_cap');
      const perPay = b.per_pay === undefined ? Number(a.per_pay)
        : usdToMicro(b.per_pay, { allowZero: true, field: 'per_pay' });
      await q`UPDATE agents SET daily_cap=${dailyCap}, per_pay=${perPay} WHERE id=${a.id} AND user_id=${u.id}`;
    } else if (b.action === 'public') {
      await q`UPDATE agents SET public=${!!b.public} WHERE id=${a.id} AND user_id=${u.id}`;
    } else throw httpErr(400, 'bad_action', 'Unknown action');
    return Response.json({ ok: true });
  } catch (e) { return fail(e); }
}

// Close: refused while sub-agents exist or a call is in flight; keys are
// revoked (not paused onto the account) and the budget returns to the
// parent or the account, all in velta_close_agent.
export async function DELETE(req) {
  try {
    const u = await requireUser(req), q = await db(), b = await readJson(req, 4096);
    const [{ r }] = await q`SELECT velta_close_agent(${u.id},${b.id}) AS r`;
    if (r === 'has_children') throw httpErr(409, 'has_children', 'Close its sub-agents first');
    if (r === 'request_in_progress') throw httpErr(409, 'request_in_progress', 'Wait for the in-progress request to settle');
    if (r !== 'ok') throw httpErr(404, 'not_found', 'Unknown agent');
    return Response.json({ ok: true });
  } catch (e) { return fail(e); }
}

import { requireUser, db, fail, httpErr, readJson } from '@/lib/core';
import { createAgent, moveBudget, setLimits } from '@/lib/agents';

// Agents and sub-agents, owner session. A sub-agent's budget is carved out
// of its parent's, its daily cap and per-call limit can only narrow its
// parent's, its model allowlist intersects its ancestors', and
// velta_reserve checks the whole chain plus the account on every call — so
// no agent, at any depth, can spend past a limit set above it. Agents can
// also manage their own direct sub-agents with their key over MCP
// (lib/mcp-account.js), inside the same rules.
export async function POST(req) {
  try {
    const u = await requireUser(req), q = await db(), b = await readJson(req, 8192);
    const r = await createAgent(q, u.id, {
      name: b.name, parentId: b.parent_agent_id || null,
      daily_cap: b.daily_cap, per_pay: b.per_pay, allowed_models: b.allowed_models,
    });
    return Response.json(r);
  } catch (e) { return fail(e); }
}

// actions: fund, withdraw, status (pause/resume), limits, public
export async function PATCH(req) {
  try {
    const u = await requireUser(req), q = await db(), b = await readJson(req, 8192);
    const [a] = await q`SELECT * FROM agents WHERE id=${b.id} AND user_id=${u.id}`;
    if (!a) throw httpErr(404, 'not_found', 'Unknown agent');
    if (b.action === 'fund' || b.action === 'withdraw') {
      await moveBudget(q, u.id, a, b.action, b.amount);
    } else if (b.action === 'status') {
      if (!['active', 'paused'].includes(b.status)) throw httpErr(400, 'bad_status', 'status must be active or paused');
      await q`UPDATE agents SET status=${b.status} WHERE id=${a.id} AND user_id=${u.id}`;
    } else if (b.action === 'limits') {
      await setLimits(q, u.id, a, { daily_cap: b.daily_cap, per_pay: b.per_pay, allowed_models: b.allowed_models });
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

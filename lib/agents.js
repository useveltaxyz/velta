// Agent logic shared by the owner console (/api/agents) and the account
// tools in MCP (lib/mcp-account.js). Money moves only through the database
// functions in lib/accounts-schema.js; this file validates and scopes.
import crypto from 'node:crypto';
import { httpErr, rid, sha256 } from './core.js';
import { agentDepth, HARD, keyExpiryDays, narrowCap, usdToMicro } from './policy.js';

const MODEL_ID = /^(?!.*\.\.)~?[A-Za-z0-9][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9][A-Za-z0-9._~:-]*)+$/;

/**
 * Model allowlist from an array or a comma/space separated string.
 * undefined = leave unchanged, null or empty = no allowlist (any model).
 */
export function parseAllowedModels(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const list = Array.isArray(value) ? value : String(value).split(/[\s,]+/);
  const ids = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
  if (!ids.length) return null;
  if (ids.length > 50) throw httpErr(400, 'too_many_models', 'An allowlist can hold up to 50 model ids');
  for (const id of ids) {
    if (id.length > 160 || !MODEL_ID.test(id)) throw httpErr(400, 'bad_model', `Not a model id: ${id.slice(0, 60)}`);
  }
  return ids;
}

export async function createAgent(q, userId, { name, parentId = null, daily_cap, per_pay, allowed_models }) {
  const clean = String(name || '').trim().replace(/\s+/g, '-').slice(0, 32) || 'agent';
  const [{ n }] = await q`SELECT count(*)::int AS n FROM agents WHERE user_id=${userId}`;
  if (n >= HARD.maxAgents) throw httpErr(400, 'too_many_agents', `Up to ${HARD.maxAgents} agents per account`);
  let parent = null;
  if (parentId) {
    [parent] = await q`SELECT id,name,daily_cap,per_pay,depth FROM agents WHERE id=${parentId} AND user_id=${userId}`;
    if (!parent) throw httpErr(400, 'bad_agent', 'Unknown parent agent');
  }
  const depth = agentDepth(parent);
  const dailyCap = narrowCap(usdToMicro(daily_cap, { allowZero: true, field: 'daily_cap' }), parent?.daily_cap, 'daily_cap');
  const perPay = narrowCap(usdToMicro(per_pay, { allowZero: true, field: 'per_pay' }), parent?.per_pay, 'per_pay');
  const models = parseAllowedModels(allowed_models) ?? null;
  const id = 'a_' + rid(10);
  for (let i = 0; i < 5; i++) {
    const num = 100000 + crypto.randomInt(900000);
    try {
      await q`INSERT INTO agents(id,user_id,name,num,daily_cap,per_pay,public,parent_agent_id,depth,allowed_models)
        VALUES(${id},${userId},${clean},${num},${dailyCap},${perPay},false,${parent?.id || null},${depth},${models})`;
      return { id, name: clean, num, depth, parent_agent_id: parent?.id || null };
    } catch (e) { if (!String(e.message).includes('unique')) throw e; }
  }
  throw httpErr(500, 'num_failed', 'Could not assign a number, try again');
}

/** Fund (parent or account -> agent) or withdraw (agent -> parent or account). */
export async function moveBudget(q, userId, agent, action, amount) {
  if (!['fund', 'withdraw'].includes(action)) throw httpErr(400, 'bad_action', 'action must be fund or withdraw');
  const x = usdToMicro(amount, { field: 'amount' });
  const [parent] = agent.parent_agent_id
    ? await q`SELECT name FROM agents WHERE id=${agent.parent_agent_id} AND user_id=${userId}` : [];
  const usd = `$${(x / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
  const description = parent
    ? (action === 'fund' ? `Allocated ${usd} from ${parent.name} to ${agent.name}` : `Returned ${usd} from ${agent.name} to ${parent.name}`)
    : (action === 'fund' ? `Funded ${agent.name}` : `Withdrew from ${agent.name}`);
  const [{ r }] = await q`SELECT velta_move_agent_budget(${userId},${agent.id},${x},${action},${description}) AS r`;
  if (r === 'insufficient_funds') {
    throw httpErr(402, 'insufficient_funds', action === 'fund'
      ? (parent ? `Not enough in the parent agent budget (${parent.name})` : 'Not enough balance')
      : 'Not enough in the agent budget');
  }
  if (r !== 'ok') throw httpErr(404, 'not_found', 'Unknown agent');
  return { moved_usd: x / 1e6, action };
}

/** Tighten or set limits. Sub-agent limits can only narrow the parent's. */
export async function setLimits(q, userId, agent, { daily_cap, per_pay, allowed_models }) {
  const [parent] = agent.parent_agent_id
    ? await q`SELECT daily_cap, per_pay FROM agents WHERE id=${agent.parent_agent_id} AND user_id=${userId}` : [];
  const dailyCap = daily_cap === undefined ? Number(agent.daily_cap)
    : narrowCap(usdToMicro(daily_cap, { allowZero: true, field: 'daily_cap' }), parent?.daily_cap, 'daily_cap');
  const perPay = per_pay === undefined ? Number(agent.per_pay)
    : narrowCap(usdToMicro(per_pay, { allowZero: true, field: 'per_pay' }), parent?.per_pay, 'per_pay');
  const models = parseAllowedModels(allowed_models);
  const next = models === undefined ? agent.allowed_models ?? null : models;
  await q`UPDATE agents SET daily_cap=${dailyCap}, per_pay=${perPay}, allowed_models=${next}
    WHERE id=${agent.id} AND user_id=${userId}`;
  return { daily_cap_usd: dailyCap / 1e6, per_call_usd: perPay / 1e6, allowed_models: next };
}

/** Mint a key bound to an agent (or the account). Shown once, stored hashed. */
export async function mintKey(q, userId, { agentId = null, name = 'Untitled', capUsd, dailyCapUsd, expiresDays } = {}) {
  const cap = usdToMicro(capUsd, { allowZero: true, field: 'cap' }) || null;
  const dailyCap = usdToMicro(dailyCapUsd, { allowZero: true, field: 'daily_cap' });
  if (cap && dailyCap > cap) throw httpErr(400, 'bad_amount', 'daily_cap cannot exceed the key total cap');
  const days = keyExpiryDays(expiresDays);
  const [{ n }] = await q`SELECT count(*)::int AS n FROM api_keys WHERE user_id=${userId} AND status <> 'revoked'`;
  if (n >= HARD.maxKeys) throw httpErr(400, 'too_many_keys', `Up to ${HARD.maxKeys} live keys per account`);
  const full = 'vk_live_' + rid(32), id = 'k_' + rid(10);
  await q`INSERT INTO api_keys(id,user_id,agent_id,name,prefix,hash,cap,daily_cap,expires_at)
    VALUES(${id},${userId},${agentId},${String(name).trim().slice(0, 40) || 'Untitled'},${full.slice(0, 14)},${sha256(full)},${cap},${dailyCap},
           ${days ? new Date(Date.now() + days * 864e5).toISOString() : null})`;
  return { id, key: full };
}

export const agentView = (a) => ({
  id: a.id, name: a.name, num: a.num, status: a.status, depth: a.depth,
  parent_agent_id: a.parent_agent_id || null,
  budget_usd: Number(a.budget) / 1e6, spent_usd: Number(a.spent) / 1e6,
  daily_cap_usd: Number(a.daily_cap) / 1e6, per_call_usd: Number(a.per_pay) / 1e6,
  allowed_models: a.allowed_models || null, receipts: a.receipts,
});

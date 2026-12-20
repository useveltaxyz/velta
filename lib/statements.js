// Daily statement for Velta's ERC-8004 identity.
//
// For each UTC day on which hourly receipt seals were closed, Velta writes
// one statement on Robinhood Chain: a zero-value transaction from the seal
// wallet to itself whose calldata is
//   "VELTA-DAY-1" (11 bytes) || agentId (uint64) || day start (uint64 unix)
//   || root (32) || seals (uint16) || receipts (uint32) || cost (uint64 micro-credits)
// root is the sorted-pair Merkle root over the day's seal roots, so every
// receipt proof from /api/seals chains up to a statement. Only totals go
// on-chain: no user, key, agent, prompt or answer.
//
// The statement is not written into the registry contract itself: writing
// there needs the identity's owner or an ERC-721 approval, and an approval
// would also let a hot key move Velta's identity. Instead, the registration
// file at /.well-known/agent-registration.json names the seal wallet as the
// anchor for these statements, and the identity stays with its owner.
//
// Off until both VELTA_SEAL_PRIVATE_KEY and VELTA_ERC8004_AGENT_ID are set.
import { db, rid } from './core.js';
import { sealConfig, sendSelfTx, rpc, SEAL_CHAIN } from './seal.js';
import { agentConfig } from './agent-registry.js';

export { STATEMENT_TAG, dayStart, sealDay, buildStatement, statementCalldata, decodeStatement } from './statement-format.js';
import { buildStatement, statementCalldata } from './statement-format.js';
const DAY_MS = 86400000;

export function statementsConfig(env = process.env) {
  const seal = sealConfig(env);
  const agent = agentConfig(env);
  return { enabled: seal.enabled && agent.registered, seal, agent };
}

/**
 * One statement pass: builds a statement for each finished UTC day (last 7
 * days) whose seals have all been sent, then sends or retries pending ones
 * and confirms sent ones. A unique day makes the claim atomic.
 */
export async function runStatements({ env = process.env, fetchFn = fetch } = {}) {
  const cfg = statementsConfig(env);
  if (!cfg.enabled) return { enabled: false };
  const q = await db();
  const days = await q`SELECT DISTINCT date_trunc('day', period_end - interval '1 second') AS day FROM receipt_seals
    WHERE receipts > 0 AND status IN ('sent','confirmed')
      AND period_end <= date_trunc('day', now()) AND period_end > now() - interval '8 days'
      AND date_trunc('day', period_end - interval '1 second') NOT IN (SELECT day FROM agent_statements)
    ORDER BY day LIMIT 3`;
  const built = [];
  for (const { day } of days) {
    const from = new Date(day), to = new Date(new Date(day).getTime() + DAY_MS);
    const waiting = await q`SELECT 1 FROM receipt_seals WHERE period_end > ${from} AND period_end <= ${to}
      AND receipts > 0 AND status NOT IN ('sent','confirmed') LIMIT 1`;
    if (waiting.length) continue; // a seal of that day is still on its way
    const seals = await q`SELECT id, period_end, root, receipts FROM receipt_seals
      WHERE period_end > ${from} AND period_end <= ${to} AND receipts > 0 AND status IN ('sent','confirmed')`;
    if (!seals.length) continue;
    const [{ cost }] = await q`SELECT COALESCE(SUM(cost), 0)::text AS cost FROM receipts WHERE seal_id = ANY(${seals.map((s) => s.id)})`;
    const st = buildStatement(seals, cost);
    const id = 'd_' + rid(14);
    const ins = await q`INSERT INTO agent_statements(id, day, agent_id, seals, receipts, cost, root, chain_id, status)
      VALUES(${id}, ${from}, ${cfg.agent.agentId}, ${st.seals}, ${st.receipts}, ${String(st.cost)}, ${st.root}, ${SEAL_CHAIN.chain_id}, 'pending')
      ON CONFLICT (day) DO NOTHING RETURNING id`;
    if (ins.length) built.push({ id, day: from.toISOString(), ...st, cost: String(st.cost) });
  }
  const sends = [];
  const pending = await q`SELECT * FROM agent_statements WHERE status IN ('pending','failed') AND attempts < 5 ORDER BY day LIMIT 2`;
  for (const s of pending) {
    try {
      const data = statementCalldata({ agentId: s.agent_id, day: s.day, root: s.root, seals: s.seals, receipts: s.receipts, cost: s.cost });
      const tx = await sendSelfTx(cfg.seal, data, fetchFn, 'statement');
      await q`UPDATE agent_statements SET status='sent', tx_hash=${tx}, attempts=attempts+1, error=NULL, sent_at=now() WHERE id=${s.id}`;
      sends.push({ id: s.id, status: 'sent', tx_hash: tx });
    } catch (e) {
      await q`UPDATE agent_statements SET status='failed', attempts=attempts+1, error=${String(e.message || e).slice(0, 200)} WHERE id=${s.id}`;
      sends.push({ id: s.id, status: 'failed' });
    }
  }
  const sent = await q`SELECT id, tx_hash FROM agent_statements WHERE status='sent' AND sent_at < now() - interval '1 minute' ORDER BY sent_at LIMIT 3`;
  for (const s of sent) {
    const rc = await rpc('eth_getTransactionReceipt', [s.tx_hash], fetchFn).catch(() => null);
    if (rc && rc.status === '0x1') {
      await q`UPDATE agent_statements SET status='confirmed', block_number=${Number(BigInt(rc.blockNumber))}, confirmed_at=now() WHERE id=${s.id}`;
    } else if (rc && rc.status === '0x0') {
      await q`UPDATE agent_statements SET status='failed', error='transaction reverted' WHERE id=${s.id}`;
    } else {
      await q`UPDATE agent_statements SET status='failed', error='not mined after 30 minutes'
        WHERE id=${s.id} AND sent_at < now() - interval '30 minutes'`;
    }
  }
  return { enabled: true, agent_id: cfg.agent.agentId, built, sends };
}

/** Public list of recent statements: totals, roots and tx hashes only. */
export async function listStatements(limit = 30, env = process.env) {
  const cfg = statementsConfig(env);
  const base = {
    enabled: cfg.enabled,
    agent_id: cfg.agent.agentId,
    anchor: cfg.seal.enabled ? cfg.seal.address : null,
    chain: { id: SEAL_CHAIN.chain_id, name: SEAL_CHAIN.name },
    format: 'calldata = "VELTA-DAY-1" || agentId (uint64 BE) || day start (uint64 BE unix seconds) || root (32 bytes) || seals (uint16 BE) || receipts (uint32 BE) || cost (uint64 BE micro-credits); root = sorted-pair keccak256 Merkle root over the day\'s hourly seal roots',
    statements: [],
  };
  if (!cfg.agent.registered) return base;
  const q = await db();
  base.statements = await q`SELECT id, day, agent_id, seals, receipts, cost::text AS cost_micro, root, chain_id, status, tx_hash, block_number, sent_at, confirmed_at
    FROM agent_statements ORDER BY day DESC LIMIT ${limit}`;
  return base;
}

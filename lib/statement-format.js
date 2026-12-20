// Pure format of Velta's daily ERC-8004 statement (see lib/statements.js).
// No database or network here, so verifiers and tests can import it alone.
import { merkle } from './merkle.js';

export const STATEMENT_TAG = Buffer.from('VELTA-DAY-1', 'utf8');
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const DAY_MS = 86400000;

/** UTC midnight that starts the day containing `t`. */
export const dayStart = (t) => new Date(Math.floor(new Date(t).getTime() / DAY_MS) * DAY_MS);
/** The day a seal belongs to: its hour ended in that day (a seal ending at 00:00 closes the day before). */
export const sealDay = (periodEnd) => dayStart(new Date(new Date(periodEnd).getTime() - 1000));

/** Pure: build a statement from one day's seals (each {root, receipts}) and the summed cost. */
export function buildStatement(seals, costMicro) {
  if (!seals.length) throw new Error('no seals');
  const ordered = [...seals].sort((a, b) => new Date(a.period_end) - new Date(b.period_end));
  const leaves = ordered.map((s) => Buffer.from(String(s.root).replace(/^0x/, ''), 'hex'));
  if (leaves.some((l) => l.length !== 32)) throw new Error('bad seal root');
  return {
    root: hex(merkle(leaves).root),
    seals: ordered.length,
    receipts: ordered.reduce((n, s) => n + Number(s.receipts || 0), 0),
    cost: BigInt(costMicro || 0),
  };
}

export function statementCalldata({ agentId, day, root, seals, receipts, cost }) {
  const a = Buffer.alloc(8); a.writeBigUInt64BE(BigInt(agentId));
  const d = Buffer.alloc(8); d.writeBigUInt64BE(BigInt(Math.floor(new Date(day).getTime() / 1000)));
  const s = Buffer.alloc(2); s.writeUInt16BE(Math.min(Number(seals), 65535));
  const r = Buffer.alloc(4); r.writeUInt32BE(Number(receipts));
  const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(cost));
  return hex(Buffer.concat([STATEMENT_TAG, a, d, Buffer.from(String(root).replace(/^0x/, ''), 'hex'), s, r, c]));
}

/** Decode a statement calldata back into its fields (for verifiers and tests). */
export function decodeStatement(data) {
  const b = Buffer.from(String(data).replace(/^0x/, ''), 'hex');
  if (b.length !== 73 || !b.subarray(0, 11).equals(STATEMENT_TAG)) return null;
  return {
    agentId: b.readBigUInt64BE(11).toString(),
    day: new Date(Number(b.readBigUInt64BE(19)) * 1000).toISOString(),
    root: hex(b.subarray(27, 59)),
    seals: b.readUInt16BE(59),
    receipts: b.readUInt32BE(61),
    cost_micro: b.readBigUInt64BE(65).toString(),
  };
}


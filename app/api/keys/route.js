import { requireUser, db, fail, rid, sha256, httpErr, readJson } from '@/lib/core';
import { HARD, keyExpiryDays, keyTransition, usdToMicro } from '@/lib/policy';

// Owner-session only. An API key itself can never create, widen or revive a
// key: there is no key-authenticated mutation route anywhere in the app.
// The full key is shown once; only sha256(key) is stored.
export async function POST(req) {
  try {
    const u = await requireUser(req), q = await db(), b = await readJson(req, 4096);
    const name = String(b.name || '').trim().slice(0, 40) || 'Untitled';
    const cap = usdToMicro(b.cap, { allowZero: true, field: 'cap' }) || null;
    const dailyCap = usdToMicro(b.daily_cap, { allowZero: true, field: 'daily_cap' });
    if (cap && dailyCap > cap) throw httpErr(400, 'bad_amount', 'daily_cap cannot exceed the key total cap');
    const days = keyExpiryDays(b.expires_days);
    const [{ n }] = await q`SELECT count(*)::int AS n FROM api_keys WHERE user_id=${u.id} AND status <> 'revoked'`;
    if (n >= HARD.maxKeys) throw httpErr(400, 'too_many_keys', `Up to ${HARD.maxKeys} live keys per account`);
    const agentId = b.agent_id || null;
    if (agentId) {
      const [a] = await q`SELECT id FROM agents WHERE id=${agentId} AND user_id=${u.id}`;
      if (!a) throw httpErr(400, 'bad_agent', 'Unknown agent');
    }
    const full = 'vk_live_' + rid(32), id = 'k_' + rid(10);
    await q`INSERT INTO api_keys(id,user_id,agent_id,name,prefix,hash,cap,daily_cap,expires_at)
      VALUES(${id},${u.id},${agentId},${name},${full.slice(0, 14)},${sha256(full)},${cap},${dailyCap},
             ${days ? new Date(Date.now() + days * 864e5).toISOString() : null})`;
    return Response.json({ id, key: full });
  } catch (e) { return fail(e); }
}

// Pause/resume, and tighten or set caps. Revoked is terminal (keyTransition).
export async function PATCH(req) {
  try {
    const u = await requireUser(req), q = await db(), b = await readJson(req, 4096);
    const [k] = await q`SELECT id,status,cap,daily_cap FROM api_keys WHERE id=${b.id} AND user_id=${u.id}`;
    if (!k) throw httpErr(404, 'not_found', 'Unknown key');
    const status = b.status === undefined ? k.status : keyTransition(k.status, b.status);
    if (k.status === 'revoked') throw httpErr(409, 'key_revoked', 'A revoked key cannot be changed; create a new key');
    const cap = b.cap === undefined ? k.cap : (usdToMicro(b.cap, { allowZero: true, field: 'cap' }) || null);
    const dailyCap = b.daily_cap === undefined ? Number(k.daily_cap)
      : usdToMicro(b.daily_cap, { allowZero: true, field: 'daily_cap' });
    if (cap && dailyCap > Number(cap)) throw httpErr(400, 'bad_amount', 'daily_cap cannot exceed the key total cap');
    await q`UPDATE api_keys SET status=${status}, cap=${cap}, daily_cap=${dailyCap}
      WHERE id=${k.id} AND user_id=${u.id} AND status <> 'revoked'`;
    return Response.json({ ok: true });
  } catch (e) { return fail(e); }
}

// Revoke, never delete: receipts and reservations keep pointing at a real
// row, the hash stays claimed, and the key can never come back. A call
// already in flight keeps its hold and settles normally; the next call is
// refused inside velta_reserve.
export async function DELETE(req) {
  try {
    const u = await requireUser(req), q = await db(), b = await readJson(req, 4096);
    const r = await q`UPDATE api_keys SET status='revoked', revoked_at=now()
      WHERE id=${b.id} AND user_id=${u.id} AND status <> 'revoked' RETURNING id`;
    if (!r.length) {
      const [k] = await q`SELECT status FROM api_keys WHERE id=${b.id} AND user_id=${u.id}`;
      if (!k) throw httpErr(404, 'not_found', 'Unknown key');
    }
    return Response.json({ ok: true, revoked: true });
  } catch (e) { return fail(e); }
}

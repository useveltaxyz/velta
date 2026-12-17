import { db, fail, fromMicro } from '@/lib/core';
export const dynamic = 'force-dynamic';
export async function GET(req) {
  try {
    const num = Number(new URL(req.url).searchParams.get('num'));
    if (!Number.isInteger(num)) return Response.json({ agent: null });
    const q = await db();
    const [a] = await q`SELECT name,num,status,spent,receipts,created_at FROM agents WHERE num=${num} AND public`;
    if (!a) return Response.json({ agent: null });
    const days = (Date.now() - new Date(a.created_at)) / 864e5, r = a.receipts;
    const level = r >= 500 && days >= 30 ? 'Established' : r >= 50 ? 'Steady' : r >= 10 ? 'Active' : 'New';
    return Response.json({ agent: { name: a.name, num: a.num, status: a.status, spent: fromMicro(a.spent), receipts: r, since: a.created_at, level } });
  } catch (e) { return fail(e); }
}

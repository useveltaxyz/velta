import { fail, httpErr, keyFromAuth, requireUser } from '@/lib/core';
import { listSeals, receiptProof, runSeal } from '@/lib/seal';
import { runStatements } from '@/lib/statements';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/seals            public list of recent receipt seals (roots and tx hashes only)
// GET /api/seals?receipt=ID Merkle proof for one of your receipts (session or Velta key)
// POST /api/seals           run a seal and a statement pass now; operator only (Bearer CRON_SECRET)
export async function GET(req) {
  try {
    rateLimit(req, 'seals', 60);
    const receipt = new URL(req.url).searchParams.get('receipt');
    if (!receipt) return Response.json(await listSeals());
    const userId = /^Bearer\s+vk_/i.test(req.headers.get('authorization') || '')
      ? (await keyFromAuth(req)).user.id
      : (await requireUser(req)).id;
    const r = await receiptProof(String(receipt).slice(0, 64), userId);
    if (!r.found) throw httpErr(404, 'not_found', 'Unknown receipt');
    return Response.json(r);
  } catch (e) { return fail(e); }
}

export async function POST(req) {
  try {
    const secret = String(process.env.CRON_SECRET || '').trim();
    const sent = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!secret || sent.length !== secret.length || sent !== secret) throw httpErr(401, 'unauthorized', 'Operator only');
    const seal = await runSeal();
    return Response.json({ ...seal, statements: await runStatements() });
  } catch (e) { return fail(e); }
}

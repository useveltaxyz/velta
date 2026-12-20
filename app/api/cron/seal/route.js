import { fail, httpErr } from '@/lib/core';
import { runSeal } from '@/lib/seal';
import { runStatements } from '@/lib/statements';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/cron/seal  operator only (Vercel Cron sends Bearer CRON_SECRET).
// Runs one seal pass and one statement pass, so receipts are sealed and the
// daily statement is written even on a day without later model calls.
export async function GET(req) {
  try {
    const secret = String(process.env.CRON_SECRET || '').trim();
    const sent = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!secret || sent.length !== secret.length || sent !== secret) throw httpErr(401, 'unauthorized', 'Operator only');
    const seal = await runSeal();
    const statements = await runStatements();
    return Response.json({ seal, statements });
  } catch (e) { return fail(e); }
}

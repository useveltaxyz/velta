import { directoryStore, fail, httpErr, readJson, requireUser } from '@/lib/core';
import { DIRECTORY_LIMITS, parseSlug } from '@/lib/directory';
import { rateLimit } from '@/lib/tools-common';
import { requireDirectory } from '../../shared';

export const dynamic = 'force-dynamic';

// POST /api/directory/{slug}/report  {reason}  one report per account per
// listing; enough reports from different accounts hide it for the operator.
export async function POST(req, { params }) {
  try {
    rateLimit(req, 'directory-report', 10);
    requireDirectory();
    const u = await requireUser(req);
    const slug = parseSlug((await params).slug);
    const b = await readJson(req, 4096);
    const reason = String(b?.reason || '').trim().slice(0, 300);
    if (reason.length < 5) throw httpErr(400, 'invalid_request', 'Say in a few words what is wrong with this tool');
    const store = await directoryStore();
    const row = await store.get(slug);
    if (!row || row.status === 'hidden') throw httpErr(404, 'not_found', 'No active tool is listed under that slug');
    if (row.owner_id === u.id) throw httpErr(400, 'own_listing', 'You cannot report your own listing; pause or delete it instead');
    const r = await store.report(row.id, u.id, reason, DIRECTORY_LIMITS.reportsToHide);
    return Response.json({ reported: r.counted, already_reported: !r.counted, hidden: !!r.hidden });
  } catch (e) { return fail(e); }
}

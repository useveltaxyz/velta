import { directoryStore, fail, httpErr, isOperator, readJson, requireUser } from '@/lib/core';
import { parseSlug, shapeListing } from '@/lib/directory';

export const dynamic = 'force-dynamic';

// Operator-only: hide or restore any directory listing.
// POST {slug, status: 'hidden'|'active', reason?}
export async function POST(req) {
  try {
    const operator = await requireUser(req);
    if (!isOperator(operator.email)) throw httpErr(403, 'operator_only', 'Only the Velta operator can hide or restore listings');
    const b = await readJson(req, 4096);
    const slug = parseSlug(b?.slug);
    if (!['hidden', 'active'].includes(b?.status)) throw httpErr(400, 'bad_status', "status must be 'hidden' or 'active'");
    const reason = b.reason ? String(b.reason).trim().slice(0, 200) : null;
    const row = await (await directoryStore()).operatorSet(slug, b.status, reason);
    if (!row) throw httpErr(404, 'not_found', 'No tool is listed under that slug');
    return Response.json({ tool: shapeListing(row, { owner: true }) });
  } catch (e) { return fail(e); }
}

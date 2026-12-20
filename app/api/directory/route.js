import { directoryStore, fail, readJson, requireUser, sessionUid, httpErr } from '@/lib/core';
import { DIRECTORY_LIMITS, matchesQuery, shapeListing, validateListing } from '@/lib/directory';
import { rateLimit } from '@/lib/tools-common';
import { DIRECTORY_NOTE, requireDirectory } from './shared';

export const dynamic = 'force-dynamic';

// GET  /api/directory?q=   active listings, most called first (public)
//                          signed in: also `mine`, every listing you own
// POST /api/directory      list a tool (signed in); live immediately
export async function GET(req) {
  try {
    rateLimit(req, 'directory', 60);
    requireDirectory();
    const store = await directoryStore();
    const q = new URL(req.url).searchParams.get('q') || '';
    const rows = (await store.list()).filter((r) => matchesQuery(r, q));
    const uid = await sessionUid();
    return Response.json({
      tools: rows.map((r) => shapeListing(r)),
      ...(uid ? { mine: (await store.mine(uid)).map((r) => shapeListing(r, { owner: true })) } : {}),
      limits: DIRECTORY_LIMITS,
      note: DIRECTORY_NOTE,
    });
  } catch (e) { return fail(e); }
}

export async function POST(req) {
  try {
    rateLimit(req, 'directory-write', 10);
    requireDirectory();
    const u = await requireUser(req);
    const l = validateListing(await readJson(req, 16 * 1024));
    const store = await directoryStore();
    const row = await store.create(u.id, l, DIRECTORY_LIMITS.maxListingsPerAccount);
    if (row === null) throw httpErr(409, 'too_many_listings', `Up to ${DIRECTORY_LIMITS.maxListingsPerAccount} listings per account`);
    if (row === 'taken') throw httpErr(409, 'slug_taken', 'That slug is already listed; pick another');
    return Response.json({ tool: shapeListing(row, { owner: true }), note: DIRECTORY_NOTE }, { status: 201 });
  } catch (e) { return fail(e); }
}

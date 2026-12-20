import { directoryStore, fail, httpErr, readJson, requireUser, sessionUid } from '@/lib/core';
import { parseSlug, shapeListing, validateListing } from '@/lib/directory';
import { rateLimit } from '@/lib/tools-common';
import { DIRECTORY_NOTE, requireDirectory } from '../shared';

export const dynamic = 'force-dynamic';

const notFound = () => httpErr(404, 'not_found', 'No tool is listed under that slug');

// GET    one listing (active ones publicly; any status for its owner)
// PATCH  owner edit: name, description, endpoint, input_schema, homepage, status (active|paused)
// DELETE owner removes the listing
export async function GET(req, { params }) {
  try {
    rateLimit(req, 'directory', 60);
    requireDirectory();
    const slug = parseSlug((await params).slug);
    const row = await (await directoryStore()).get(slug);
    const uid = await sessionUid();
    const owner = !!row && !!uid && row.owner_id === uid;
    if (!row || (row.status !== 'active' && !owner)) throw notFound();
    return Response.json({ tool: shapeListing(row, { owner }), note: DIRECTORY_NOTE });
  } catch (e) { return fail(e); }
}

export async function PATCH(req, { params }) {
  try {
    rateLimit(req, 'directory-write', 20);
    requireDirectory();
    const u = await requireUser(req);
    const slug = parseSlug((await params).slug);
    const change = validateListing(await readJson(req, 16 * 1024), { partial: true });
    const row = await (await directoryStore()).update(u.id, slug, change);
    if (!row) throw notFound();
    return Response.json({ tool: shapeListing(row, { owner: true }) });
  } catch (e) { return fail(e); }
}

export async function DELETE(req, { params }) {
  try {
    rateLimit(req, 'directory-write', 20);
    requireDirectory();
    const u = await requireUser(req);
    const slug = parseSlug((await params).slug);
    if (!(await (await directoryStore()).remove(u.id, slug))) throw notFound();
    return Response.json({ deleted: slug });
  } catch (e) { return fail(e); }
}

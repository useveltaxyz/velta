import { after } from 'next/server';
import { fail, keyFromAuth, readJson, requireUser } from '@/lib/core';
import { DIRECTORY_LIMITS } from '@/lib/directory';
import { runDirectoryCall } from '@/lib/directory-call';
import { maybeSeal } from '@/lib/seal';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// POST /api/directory/{slug}/call  body = the tool's arguments (JSON object)
// Auth: Authorization: Bearer <Velta key>, or a signed-in session.
// Free: nothing is charged. Every call writes a zero-cost receipt.
export async function POST(req, { params }) {
  try {
    rateLimit(req, 'directory-call', 120);
    const { slug } = await params;
    const hasKey = /^Bearer\s+\S/i.test(req.headers.get('authorization') || '');
    const { user, key } = hasKey ? await keyFromAuth(req) : { user: await requireUser(req), key: null };
    const args = await readJson(req, DIRECTORY_LIMITS.maxArgsBytes + 1024);
    const out = await runDirectoryCall({ slug, args, user, key });
    after(() => maybeSeal());
    return Response.json(out);
  } catch (e) { return fail(e); }
}

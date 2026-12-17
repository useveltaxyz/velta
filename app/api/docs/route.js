import { fail } from '@/lib/core';
import { apiDocs } from '@/lib/tools-docs';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

export async function GET(req) {
  try {
    rateLimit(req, 'docs', 60);
    return Response.json(apiDocs());
  } catch (e) { return fail(e); }
}

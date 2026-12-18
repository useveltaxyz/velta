import { fail } from '@/lib/core';
import { openApiSpec } from '@/lib/openapi';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

// OpenAPI 3.1 description of the public API, generated from the same source
// as /docs and GET /api/docs.
export async function GET(req) {
  try {
    rateLimit(req, 'openapi', 60);
    return Response.json(openApiSpec(), {
      headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' },
    });
  } catch (e) { return fail(e); }
}

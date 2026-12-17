import { fail } from '@/lib/core';
import { catalogTool } from '@/lib/tools-catalog';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

// Broad browsing catalog, no account. Callable models are the far smaller
// allowlist at /api/v1/models; every row here says which it is.
export async function GET(req) {
  try {
    rateLimit(req, 'catalog', 60);
    const args = Object.fromEntries(new URL(req.url).searchParams);
    return Response.json(await catalogTool(args));
  } catch (e) { return fail(e); }
}

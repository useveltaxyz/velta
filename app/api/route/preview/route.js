import { fail, readJson } from '@/lib/core';
import { routePreviewTool } from '@/lib/tools-catalog';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

// Deterministic route preview. The prompt is inspected in memory only:
// not stored, not logged, not sent to any model.
export async function POST(req) {
  try {
    rateLimit(req, 'route-preview', 30);
    return Response.json(await routePreviewTool(await readJson(req, 32 * 1024)));
  } catch (e) { return fail(e); }
}

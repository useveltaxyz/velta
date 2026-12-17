import { fail, readJson } from '@/lib/core';
import { webSearch } from '@/lib/tools-web';
import { rateLimit } from '@/lib/tools-common';
export const dynamic = 'force-dynamic';

// POST /api/search {query, max_results?} — env-gated web search, OFF by
// default (VELTA_WEB_SEARCH unset): 503 search_disabled, no provider
// request. Provider: VELTA_WEB_SEARCH_PROVIDER=ddg-lite|tavily|brave
// (tavily/brave need their server key). Read-only, no account. Provider
// failure is search_unavailable, never invented or empty-looking results.
export async function POST(req) {
  try {
    rateLimit(req, 'web-search', 20);
    const args = await readJson(req, 4096);
    return Response.json(await webSearch(args));
  } catch (e) { return fail(e); }
}

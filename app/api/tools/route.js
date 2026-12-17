import { fail } from '@/lib/core';
import { publicToolList, webSearchStatus } from '@/lib/tools';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

export async function GET(req) {
  try {
    rateLimit(req, 'tools-list', 60);
    return Response.json({
      tools: publicToolList(),
      call: 'POST /api/tools/<name> with the arguments as the JSON body, or use the MCP endpoint at POST /api/mcp',
      web_search: webSearchStatus(process.env),
      note: 'All tools are read-only and need no account. Model completions are not tools and MCP never accepts a key: use a Velta key on the public free tier behind its kill switch.',
    });
  } catch (e) { return fail(e); }
}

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
      note: 'All tools here are read-only and need no account. Model calls and sub-agent management are MCP account tools: POST /api/mcp with Authorization: Bearer <Velta key>, inside every budget and cap.',
    });
  } catch (e) { return fail(e); }
}

import { fail, httpErr, readJson } from '@/lib/core';
import { toolByName } from '@/lib/tools';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  try {
    const { name } = await params;
    const tool = toolByName(name);
    if (!tool) throw httpErr(404, 'unknown_tool', 'Unknown tool. GET /api/tools lists them.');
    rateLimit(req, `tool:${tool.name}`, tool.ratePerMinute);
    const args = await readJson(req, 32 * 1024);
    return Response.json({ tool: tool.name, result: await tool.run(args) });
  } catch (e) { return fail(e); }
}

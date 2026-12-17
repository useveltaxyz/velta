import { fail, readJson } from '@/lib/core';
import { MCP_PROTOCOLS, MCP_SERVER, handleMcp } from '@/lib/tools';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';

// Remote MCP server: JSON-RPC 2.0 over HTTP, stateless, no SSE stream.
// Read-only tools only, same per-IP limits as REST.
export async function POST(req) {
  try {
    rateLimit(req, 'mcp', 120);
    const message = await readJson(req, 32 * 1024);
    const reply = await handleMcp(message, {
      beforeCall: (tool) => rateLimit(req, `tool:${tool.name}`, tool.ratePerMinute),
    });
    if (reply === null) return new Response(null, { status: 202 }); // notification
    return Response.json(reply);
  } catch (e) { return fail(e); }
}

export async function GET(req) {
  // MCP clients asking for a server-initiated SSE stream get a clean 405;
  // humans get told what this is.
  if ((req.headers.get('accept') || '').includes('text/event-stream')) {
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  }
  return Response.json({
    server: MCP_SERVER,
    transport: 'JSON-RPC 2.0 over HTTP (POST), stateless, no SSE',
    protocol_versions: MCP_PROTOCOLS,
    methods: ['initialize', 'ping', 'tools/list', 'tools/call', 'notifications/initialized'],
    docs: '/docs',
  });
}

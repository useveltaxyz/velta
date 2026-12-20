import { after } from 'next/server';
import { fail, keyFromAuth, readJson } from '@/lib/core';
import { MCP_PROTOCOLS, MCP_SERVER, handleMcp } from '@/lib/tools';
import { accountContext } from '@/lib/mcp-account';
import { maybeSeal } from '@/lib/seal';
import { rateLimit } from '@/lib/tools-common';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Remote MCP server: JSON-RPC 2.0 over HTTP, stateless, no SSE stream.
// Without a key: the read-only tools, same per-IP limits as REST.
// With Authorization: Bearer <Velta key>: the account tools as well, scoped
// to that key (lib/mcp-account.js). A malformed or unknown key is a 401,
// never a silent fall back to read-only.
export async function POST(req) {
  try {
    rateLimit(req, 'mcp', 120);
    const hasKey = /^Bearer\s+\S/i.test(req.headers.get('authorization') || '');
    const account = hasKey ? accountContext(await keyFromAuth(req)) : null;
    const message = await readJson(req, 64 * 1024);
    const reply = await handleMcp(message, {
      account,
      beforeCall: (tool) => rateLimit(req, `tool:${tool.name}`, tool.ratePerMinute),
    });
    if (account && ['velta_ask_model', 'velta_directory_call'].includes(message?.params?.name)) after(() => maybeSeal());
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
    auth: 'None for the read-only tools. Send Authorization: Bearer <Velta key> to add velta_ask_model, velta_get_balance, velta_list_agents, velta_create_agent, velta_fund_agent, velta_set_agent_status, velta_directory_search and velta_directory_call, scoped to that key.',
    docs: '/docs',
  });
}

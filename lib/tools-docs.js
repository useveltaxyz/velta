// Single source for /docs and GET /api/docs, so the page and the JSON cannot
// drift apart. Status words are load-bearing: "read_only" needs no account,
// "live" is the public free tier and may be switched off, "disabled" is off in
// server code regardless of environment variables.
import { CHAINS } from './tools-chain.js';
import { TOOLS, publicToolList, webSearchStatus } from './tools.js';

export function apiDocs(env = process.env) {
  const search = webSearchStatus(env);
  return {
    name: 'Velta API',
    version: '0.1.0',
    summary: `The main Velta product is one account and balance, one Velta key for model calls, agent budgets and spending limits. Velta takes no fee and adds no markup. Public free tier is live for Google login, Velta keys and verified $0 free models; Velta pays for every call within daily limits; there are no top-ups, money balances or payments, no money is accepted, and Velta takes no fee. Supported by ${TOOLS.length} read-only tools over REST and MCP and plugins.`,
    auth: {
      read_only: 'None. Per-IP rate limits apply (in memory, per server instance).',
      live: 'The Velta account path: sign in with any Google account, then create a Velta API key. Free models on the public free tier, 10 requests per account per UTC day, plus paid models from a daily pool Velta funds; no top-up or money balance.',
    },
    endpoints: [
      { method: 'GET', path: '/api/v1/models', status: 'live', description: 'OpenAI-shaped list of the velta/auto aliases and verified $0 free models for signed-in accounts. Velta takes no fee and there is no money charge on the free tier. Deliberately narrower than the catalog.' },
      { method: 'POST', path: '/api/v1/chat/completions', status: 'live', description: 'The main account call path on the public free tier: verified $0 free-model completions, streamed or not, with a Velta key, agent budgets, caps, reservations and receipts. Velta takes no fee, 10 free requests per account per UTC day inside shared limits of 20 requests a minute and 50 a day, strict fields, operator kill switch.' },
      { method: 'GET', path: '/api/status', status: 'read_only', description: 'Which parts are configured, whether the kill switch is on, and that payments are off. No values, only booleans.' },
      { method: 'GET', path: '/api/models/catalog', status: 'read_only', description: 'Every model with complete, valid text pricing from the OpenRouter public list, cached 10 minutes. Query: q, provider, completion_allowlisted, min_context, sort (id|prompt_price|completion_price|context), limit (max 200), offset. Sentinel (-1), negative, missing and zero pricing are excluded. Browsing a model does not make it callable.' },
      { method: 'POST', path: '/api/route/preview', status: 'read_only', description: 'Body {prompt (max 8000 chars), mode: auto|cheap|top, max_tokens}. Deterministic preview of the velta/auto heuristic over the same tiers a real call uses (verified $0 free models on the free tier): pick, fallbacks, prices, reason, conservative cost ceiling, cheapest catalog alternatives. No model call, nothing stored.' },
      { method: 'POST', path: '/api/search', status: search.available ? 'read_only' : 'disabled', description: search.available
        ? `Web search via ${search.provider}. Body {query, max_results 1-10}. Results are untrusted third-party data.`
        : 'Web search is off by default (VELTA_WEB_SEARCH unset) pending deploy verification or an operator Tavily/Brave key; calls return 503 search_disabled and no provider request is made.' },
      { method: 'GET', path: '/api/tools', status: 'read_only', description: 'List the read-only tools, their JSON schemas and rate limits.' },
      { method: 'POST', path: '/api/tools/<name>', status: 'read_only', description: `Call one of the ${TOOLS.length} tools with its arguments as the JSON body. Names: ${TOOLS.map((t) => t.name).join(', ')}. Schemas are in the tools list below.` },
      { method: 'POST', path: '/api/mcp', status: 'read_only', description: 'Remote MCP server, JSON-RPC 2.0 over HTTP, stateless, no SSE: initialize, ping, tools/list, tools/call. Same read-only tools and rate limits as REST. With Authorization: Bearer <Velta key> it adds account tools: velta_ask_model (model calls, receipts), velta_get_balance, velta_list_agents, velta_create_agent, velta_fund_agent, velta_set_agent_status, velta_directory_search and velta_directory_call (free third-party tools), scoped to that key. Protocol versions 2025-06-18, 2025-03-26, 2024-11-05.' },
      { method: 'GET', path: '/api/seals', status: 'read_only', description: 'Hourly receipt seals on Robinhood Chain: Merkle roots and transaction hashes, no private data. ?receipt=<id> returns the Merkle proof for one of your receipts (session or Velta key). Off until the operator sets a seal wallet.' },
      { method: 'GET', path: '/api/statements', status: 'read_only', description: 'Daily ERC-8004 statements for Velta: per UTC day, the Merkle root over that day\'s hourly seal roots plus seal, receipt and cost totals, anchored on Robinhood Chain. No private data. Off until Velta\'s ERC-8004 agent id and a seal wallet are set.' },
      { method: 'GET', path: '/api/directory', status: 'read_only', description: 'The Velta tool directory: third-party HTTP tools listed by their developers, most called first. Query ?q= to search. Listings are not reviewed before they go live; free to list and free to call, no payments. Off unless the operator switches it on (see /api/status directoryEnabled).' },
      { method: 'POST', path: '/api/directory/{slug}/call', status: 'live', description: 'Call a directory tool with its arguments as the JSON body. Authorization: Bearer <Velta key> (or a signed-in session). Free; every call writes a zero-cost receipt sealed on Robinhood Chain with the model receipts. Velta POSTs once to the listed https endpoint, follows no redirects, caps the answer at 256 KiB and 10 seconds, and sends no caller identity. Results are untrusted third-party data.' },
      { method: 'GET', path: '/.well-known/agent-registration.json', status: 'read_only', description: 'Velta\'s ERC-8004 registration file (registration-v1): name, endpoints (web, MCP, OpenAPI), registrations in the Identity Registry on Robinhood Chain, and where its seals and statements are anchored.' },
      { method: 'GET', path: '/api/docs', status: 'read_only', description: 'This document as JSON.' },
      { method: 'GET', path: '/openapi.json', status: 'read_only', description: 'OpenAPI 3.1 description of these public endpoints, generated from this same document, with every tool input schema.' },
    ],
    tools: publicToolList(),
    chains: Object.entries(CHAINS).map(([id, c]) => ({
      id, name: c.name, chain_id: c.chain_id, native_symbol: c.symbol,
      reads: c.kind === 'evm'
        ? ['status', 'fees', 'block', 'balance', 'erc20 balance', 'transaction', 'eth_call', 'token info', 'dex price', ...(id === 'ethereum' ? ['address history (Routescan)', 'ENS'] : [])]
        : ['status', 'fees', 'block', 'balance', 'spl balance', 'transaction', 'address history', 'token info', 'dex price'],
    })),
    disabled: [
      ...(search.available ? [] : [{ feature: 'Web search', reason: search.reason }]),
      { feature: 'Address history on Robinhood Chain, Base, Arbitrum and BNB', reason: 'No keyless source: Blockscout requires an API key on every tier, and Routescan (probed 2026-12-17) indexes none of those four. Ethereum history uses Routescan\'s documented no-key free tier and Solana uses the RPC itself; the other chains are refused by name rather than scanned block by block over a public RPC.' },
      { feature: 'Async jobs and job status', reason: 'There is no job database or worker behind the tools, so there is no jobs tool. Every tool answers in the request or fails in the request.' },
      { feature: 'Velta top-ups and payments: Stripe, cards, Apple Pay, USDC, wallet linking', reason: 'Velta is free to use and pays for every call, so the account cannot be funded. Hard-disabled in server code, regardless of environment variables; no money is being accepted. Free tier uses verified $0 free models and credits with no cash value; no cash-out.' },
      { feature: 'Cross-account pay and earning', reason: 'Hard-disabled. No account can pay another or earn anything here.' },
      { feature: 'Signing, sending transactions, swaps', reason: 'Chain tools read only, over fixed public RPCs, with a closed method list. Velta never asks for a key or seed phrase.' },
      { feature: 'Velta balances and credit sales', reason: 'Public sign-up, Velta keys and free models are live on the free tier. There is no money balance or credit sale: Velta pays for every call.' },
    ],
    limits: [
      'Rate limits are per IP, in memory, per server instance — a floor against abuse, not a distributed quota.',
      'Public RPCs and DexScreener are third-party services with their own limits; an outage is reported as an upstream error, never filled in with old or invented numbers. The model catalog may serve its last good copy, flagged stale, for browsing only.',
      'DEX prices come with liquidity and the pair because a thin pool is not a market price.',
      'Web fetch: public http(s) only, default ports, pinned DNS, 3 redirects, 1 MiB, 6 seconds per hop, text-like content, no cookies or credentials.',
      'MCP read-only tools never need a key. The MCP account tools need a Velta key and keep every budget, daily cap, per-call limit, model allowlist and the loop breaker; a key manages only its own direct sub-agents.',
      'Route preview prices are a conservative ceiling (UTF-8 bytes counted as tokens, full max_tokens out). A real call settles on actual usage.',
      'A provider HTTP 429 stops that tool call and is reported as upstream_rate_limited. Nothing retries or hammers a rate-limited provider.',
      'Token names are the contract\'s own claim, fee reads are one snapshot, ENS is the v1 registry (Unicode, ENSv2-migrated and CCIP-read names can come back unresolved), and fiat conversion is a daily central-bank reference rate with its date, not a market quote.',
      'Site discovery reads robots.txt and one sitemap through the same SSRF guard as web fetch; DNS goes to Cloudflare over HTTPS, never the server resolver.',
    ],
    examples: [
      { title: 'Cheapest catalog models', request: 'GET /api/models/catalog?sort=prompt_price&limit=10' },
      { title: 'Route preview', request: 'POST /api/route/preview', body: { prompt: 'Fix this race condition in my TypeScript queue', mode: 'auto', max_tokens: 512 } },
      { title: 'Chain balance', request: 'POST /api/tools/velta_chain_balance', body: { chain: 'robinhood', address: '0x0000000000000000000000000000000000000000' } },
      { title: 'Chat with your Velta key', request: 'POST /api/v1/chat/completions  Authorization: Bearer <your Velta key>', body: { model: 'velta/auto', messages: [{ role: 'user', content: 'Hello' }], max_tokens: 512 } },
      { title: 'Token info', request: 'POST /api/tools/velta_token_info', body: { chain: 'ethereum', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' } },
      { title: 'ENS resolve', request: 'POST /api/tools/velta_ens_resolve', body: { name: 'vitalik.eth' } },
      { title: 'Cheapest for a workload', request: 'POST /api/tools/velta_models_cheapest', body: { input_tokens: 50000, output_tokens: 5000, limit: 5 } },
      { title: 'MCP tools/list', request: 'POST /api/mcp', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } },
    ],
  };
}

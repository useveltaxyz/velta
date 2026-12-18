import test from 'node:test';
import assert from 'node:assert/strict';
import { queryCatalog, routePreview, sanitizeBroadCatalog } from '../lib/tools-catalog.js';
import { sanitizeFreeCatalog } from '../lib/policy.js';
import { extractText, isPublicIp, parseFetchUrl, webFetch } from '../lib/tools-web.js';
import { base58Bytes, chainBalance, chainStatus, chainTx, decodeAbiString, evmCall, formatUnits, tokenPrice } from '../lib/tools-chain.js';
import { TOOLS, handleMcp } from '../lib/tools.js';
import { createRateLimiter } from '../lib/tools-common.js';
import { apiDocs } from '../lib/tools-docs.js';

const model = (id, prompt, completion, extra = {}) => ({
  id, name: id, context_length: 128000,
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  pricing: { prompt: String(prompt), completion: String(completion) }, ...extra,
});
const RAW = [
  model('mistralai/mistral-small-3.2-24b-instruct', 0.0000001, 0.0000003),
  model('openai/gpt-4o-mini', 0.00000015, 0.0000006),
  model('openai/gpt-4.1', 0.000002, 0.000008),
  model('anthropic/claude-sonnet-4.5', 0.000003, 0.000015),
  model('someone/tiny', 0.00000001, 0.00000002),
  model('someone/sentinel', -1, -1),
  model('someone/negative', -0.000001, 0.000001),
  model('someone/free', 0, 0),
  { id: 'someone/incomplete', pricing: { prompt: '0.000001' } },
  { id: 'someone/nonsense', pricing: { prompt: '5', completion: '5' } },
  model('someone/painter', 0.000001, 0.000001, { architecture: { input_modalities: ['text'], output_modalities: ['image'] } }),
  model('someone/tiny', 0.000009, 0.000009), // duplicate id
  { id: '../evil', pricing: { prompt: '0.000001', completion: '0.000001' } },
];
const ALLOWED = ['mistralai/mistral-small-3.2-24b-instruct', 'openai/gpt-4o-mini', 'openai/gpt-4.1', 'openai/gpt-4o', 'anthropic/claude-sonnet-4.5'];
const CATALOG = sanitizeBroadCatalog(RAW, ALLOWED);

test('broad catalog keeps valid pricing only and marks the allowlist', () => {
  assert.deepEqual(CATALOG.map((m) => m.id), [
    'anthropic/claude-sonnet-4.5', 'mistralai/mistral-small-3.2-24b-instruct',
    'openai/gpt-4.1', 'openai/gpt-4o-mini', 'someone/tiny',
  ]);
  const tiny = CATALOG.find((m) => m.id === 'someone/tiny');
  assert.equal(tiny.completion_allowlisted, false);
  assert.equal(tiny.velta_pricing_usd, null, 'no Velta price for a model we cannot call');
  assert.equal(tiny.upstream_pricing_usd.prompt_per_1m, 0.01, 'first duplicate wins');
  const mini = CATALOG.find((m) => m.id === 'openai/gpt-4o-mini');
  assert.equal(mini.completion_allowlisted, true);
  assert.equal(mini.upstream_pricing_usd.prompt_per_1m, 0.15);
  assert.equal(mini.velta_pricing_usd.prompt_per_1m, 0.15);
});

test('catalog query filters, sorts and pages, and refuses unknown fields', () => {
  assert.equal(queryCatalog(CATALOG, { completion_allowlisted: '1' }).total, 4);
  assert.equal(queryCatalog(CATALOG, { sort: 'prompt_price', limit: 1 }).data[0].id, 'someone/tiny');
  assert.equal(queryCatalog(CATALOG, { provider: 'openai' }).total, 2);
  assert.equal(queryCatalog(CATALOG, { limit: 2, offset: 4 }).data.length, 1);
  assert.equal(queryCatalog(CATALOG, {}).data[0]._raw, undefined, 'internal pricing never leaks');
  assert.throws(() => queryCatalog(CATALOG, { sort: 'vibes' }), /sort must be one of/);
  assert.throws(() => queryCatalog(CATALOG, { limit: 5000 }), /limit must be/);
  assert.throws(() => queryCatalog(CATALOG, { admin: true }), /Unknown field/);
});

const PAID = { VELTA_PAID_MODELS: '1', VELTA_UPSTREAM_FUNDED: '1' };
test('route preview is deterministic, allowlist-only and stores nothing (paid models enabled)', () => {
  const simple = routePreview(CATALOG, { prompt: 'hello there' }, PAID);
  assert.equal(simple.tier, 'fast');
  assert.equal(simple.pick.id, 'mistralai/mistral-small-3.2-24b-instruct');
  assert.equal(simple.stored, false);
  assert.ok(simple.estimated_max_usd > 0);
  assert.deepEqual(routePreview(CATALOG, { prompt: 'hello there' }, PAID), simple);

  const hard = routePreview(CATALOG, { prompt: 'Analyze this code and prove there is no race condition: ```js function f(){}```' }, PAID);
  assert.equal(hard.tier, 'top');
  assert.equal(hard.pick.id, 'anthropic/claude-sonnet-4.5');
  assert.equal(hard.pick.completion_allowlisted, true);
  // Cheapest browsable alternative may be uncallable, and says so.
  assert.equal(hard.catalog_alternatives_by_price[0].id, 'someone/tiny');
  assert.equal(hard.catalog_alternatives_by_price[0].completion_allowlisted, false);

  assert.equal(routePreview(CATALOG, { prompt: 'x', mode: 'cheap' }, PAID).tier, 'fast');
  assert.throws(() => routePreview(CATALOG, { prompt: 'x'.repeat(8001) }, {}), /8000/);
  assert.throws(() => routePreview([], { prompt: 'hi' }, {}), /verified pricing/);
  assert.throws(() => routePreview(CATALOG, { prompt: 'hi', stream: true }, {}), /Unknown field/);
});

test('route preview on the free tier only picks verified $0 models a free call can use', () => {
  const FREE = sanitizeFreeCatalog([
    { id: 'google/gemma-4-26b-a4b-it:free', name: 'Gemma', context_length: 32000, pricing: { prompt: '0', completion: '0', request: '0' } },
    { id: 'z-ai/glm-5.3:free', name: 'GLM', context_length: 32000, pricing: { prompt: '0', completion: '0', request: '0' } },
  ]);
  const simple = routePreview(CATALOG, { prompt: 'hello there' }, {}, FREE);
  assert.equal(simple.pick.id, 'google/gemma-4-26b-a4b-it:free');
  assert.equal(simple.estimated_max_usd, 0);
  const hard = routePreview(CATALOG, { prompt: 'Analyze this code and prove there is no race condition: ```js function f(){}```' }, {}, FREE);
  assert.equal(hard.tier, 'top');
  assert.equal(hard.pick.id, 'z-ai/glm-5.3:free');
  assert.throws(() => routePreview(CATALOG, { prompt: 'hi' }, {}), /verified pricing/);
});

test('SSRF: public address check covers private, metadata and reserved ranges', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.4', '192.168.1.1', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1', '::1', 'fe80::1', 'fd00::1',
    '::ffff:127.0.0.1', '2001:db8::1', '2002:7f00:1::1', 'ff02::1']) {
    assert.equal(isPublicIp(ip), false, ip);
  }
  for (const ip of ['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) assert.equal(isPublicIp(ip), true, ip);
});

test('SSRF: URL parsing refuses schemes, credentials, ports and internal names', () => {
  for (const url of ['file:///etc/passwd', 'gopher://example.com/', 'https://user:pw@example.com/',
    'https://example.com:8443/', 'http://localhost/', 'http://metadata.google.internal/',
    'http://intranet/', 'https://box.local/', 'not a url']) {
    assert.throws(() => parseFetchUrl(url), undefined, url);
  }
  assert.equal(parseFetchUrl('https://Example.COM/a#frag').toString(), 'https://example.com/a');
});

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

test('web fetch pins the validated address, extracts text, revalidates redirects', async () => {
  let pinned = null;
  const ok = await webFetch({ url: 'https://example.com/page' }, {
    lookup: publicLookup,
    transport: async (url, p) => {
      pinned = p;
      return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
        body: Buffer.from('<html><head><title>Hi &amp; bye</title><script>steal()</script></head><body><h1>Title</h1><p>Real &lt;text&gt;</p></body></html>') };
    },
  });
  assert.equal(pinned.address, '93.184.216.34');
  assert.equal(ok.title, 'Hi & bye');
  assert.match(ok.text, /Real <text>/);
  assert.doesNotMatch(ok.text, /steal/);

  // A host with one public and one private record is refused outright.
  await assert.rejects(webFetch({ url: 'https://example.com/' }, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }],
    transport: async () => { throw new Error('must not connect'); },
  }), /non-public/);

  // Redirect into the metadata service dies on the second lap.
  await assert.rejects(webFetch({ url: 'https://example.com/' }, {
    lookup: publicLookup,
    transport: async () => ({ status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' }, body: Buffer.alloc(0) }),
  }), /not public/);

  await assert.rejects(webFetch({ url: 'https://example.com/x.png' }, {
    lookup: publicLookup,
    transport: async () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.from('x') }),
  }), /text-like/);

  const missing = await webFetch({ url: 'https://example.com/gone' }, {
    lookup: publicLookup,
    transport: async () => ({ status: 404, headers: { 'content-type': 'text/html' }, body: Buffer.from('secret-ish error page') }),
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.text, '');
  assert.equal(extractText('<p>a</p><p>b</p>').text, 'a\nb');
});

/* Chain mocks: a fetchFn that answers JSON-RPC by method. */
const rpcMock = (answers) => async (url, init) => {
  const { method, params } = JSON.parse(init.body);
  const a = typeof answers[method] === 'function' ? answers[method](params, url) : answers[method];
  if (a === undefined) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: `no ${method}` } }), { status: 200 });
  if (a?.__error) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: 3, message: a.__error } }), { status: 200 });
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: a }), { status: 200 });
};
const word = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
const abiString = (s) => `0x${(32).toString(16).padStart(64, '0')}${s.length.toString(16).padStart(64, '0')}${Buffer.from(s).toString('hex').padEnd(64, '0')}`;

test('chain status verifies the endpoint chain id', async () => {
  const good = { fetchFn: rpcMock({ eth_chainId: '0x1237', eth_blockNumber: '0x100', eth_gasPrice: '0x2540be400' }) };
  const s = await chainStatus({ chain: 'robinhood' }, good);
  assert.equal(s.chain_id, 4663);
  assert.equal(s.block_number, 256);
  assert.equal(s.gas_price_gwei, '10');
  await assert.rejects(chainStatus({ chain: 'robinhood' },
    { fetchFn: rpcMock({ eth_chainId: '0x1', eth_blockNumber: '0x1', eth_gasPrice: '0x1' }) }), /unexpected chain id/);
  await assert.rejects(chainStatus({ chain: 'dogecoin' }), /chain must be one of/);
});

test('EVM and Solana balances, token reads, tx and eth_call', async () => {
  const deps = { fetchFn: rpcMock({
    eth_getBalance: '0xde0b6b3a7640000', eth_getTransactionCount: '0x7', eth_getCode: '0x',
    eth_call: ([{ data }]) => data.startsWith('0x70a08231') ? word(1500000) : data.startsWith('0x313ce567') ? word(6) : abiString('USDG'),
  }) };
  const b = await chainBalance({ chain: 'base', address: `0x${'a'.repeat(40)}`, token: `0x${'b'.repeat(40)}` }, deps);
  assert.equal(b.native.balance, '1');
  assert.equal(b.nonce, 7);
  assert.equal(b.is_contract, false);
  assert.deepEqual([b.token.symbol, b.token.decimals, b.token.balance], ['USDG', 6, '1.5']);
  await assert.rejects(chainBalance({ chain: 'base', address: '0x123' }), /20-byte/);

  const sol = await chainBalance({ chain: 'solana', address: '11111111111111111111111111111111' },
    { fetchFn: rpcMock({ getBalance: { context: { slot: 9 }, value: 1500000000 } }) });
  assert.equal(sol.native.balance, '1.5');
  assert.equal(base58Bytes('11111111111111111111111111111111'), 32);
  assert.equal(base58Bytes('0OIl'), null);

  const hash = `0x${'c'.repeat(64)}`;
  const tx = await chainTx({ chain: 'ethereum', hash }, { fetchFn: rpcMock({
    eth_getTransactionByHash: { blockNumber: '0x10', from: `0x${'a'.repeat(40)}`, to: `0x${'b'.repeat(40)}`, value: '0x0', nonce: '0x1', gas: '0x5208', input: '0xa9059cbb0000' },
    eth_getTransactionReceipt: { status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x2540be400', logs: [{}], contractAddress: null },
  }) });
  assert.equal(tx.status, 'success');
  assert.equal(tx.input_selector, '0xa9059cbb');
  assert.equal((await chainTx({ chain: 'ethereum', hash },
    { fetchFn: rpcMock({ eth_getTransactionByHash: null, eth_getTransactionReceipt: null }) })).found, false);

  const reverted = await evmCall({ chain: 'bnb', to: `0x${'b'.repeat(40)}`, data: '0x18160ddd' },
    { fetchFn: rpcMock({ eth_call: { __error: 'execution reverted' } }) });
  assert.equal(reverted.ok, false);
  assert.equal(reverted.reverted, true);
  await assert.rejects(evmCall({ chain: 'solana', to: `0x${'b'.repeat(40)}`, data: '0x18160ddd' }), /chain must be one of/);
  await assert.rejects(evmCall({ chain: 'bnb', to: `0x${'b'.repeat(40)}`, data: '0x123' }), /calldata/);
  assert.equal(formatUnits(0n, 18), '0');
  assert.equal(decodeAbiString(abiString('WETH')), 'WETH');
});

test('token price picks the liquid pair and warns about thin pools', async () => {
  const token = `0x${'d'.repeat(40)}`;
  const pairs = [
    { baseToken: { address: token, symbol: 'X' }, quoteToken: { symbol: 'WETH' }, priceUsd: '9', liquidity: { usd: 50 }, dexId: 'thin' },
    { baseToken: { address: token.toUpperCase().replace('0X', '0x'), symbol: 'X' }, quoteToken: { symbol: 'WETH' }, priceUsd: '1.25', liquidity: { usd: 500000 }, volume: { h24: 1000 }, dexId: 'real', pairAddress: '0xpair' },
    { baseToken: { address: `0x${'e'.repeat(40)}`, symbol: 'OTHER' }, priceUsd: '3', liquidity: { usd: 9999999 } },
  ];
  const p = await tokenPrice({ chain: 'arbitrum', address: token },
    { fetchFn: async () => new Response(JSON.stringify(pairs), { status: 200 }) });
  assert.equal(p.price_usd, '1.25');
  assert.equal(p.dex, 'real');
  const none = await tokenPrice({ chain: 'arbitrum', address: token },
    { fetchFn: async () => new Response('[]', { status: 200 }) });
  assert.equal(none.found, false);
});

test('MCP: initialize, list, call, errors, notifications, no batches', async () => {
  const init = await handleMcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'velta-read-only');
  assert.equal((await handleMcp({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).result.protocolVersion, '2025-03-26');

  const list = await handleMcp({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.equal(list.result.tools.length, TOOLS.length);
  assert.ok(list.result.tools.every((t) => t.annotations.readOnlyHint && t.inputSchema.additionalProperties === false));
  assert.ok(!list.result.tools.some((t) => /search|completion|send|sign|pay/i.test(t.name)), 'no search, no completions, no writes');

  const call = await handleMcp(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'velta_chain_status', arguments: { chain: 'solana' } } },
    { deps: { fetchFn: rpcMock({ getSlot: 12345 }) } });
  assert.equal(call.result.isError, false);
  assert.equal(call.result.structuredContent.slot, 12345);
  assert.equal(JSON.parse(call.result.content[0].text).slot, 12345);

  const badArgs = await handleMcp({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'velta_chain_status', arguments: { chain: 'nope' } } });
  assert.equal(badArgs.result.isError, true);
  assert.equal((await handleMcp({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'velta_send_money' } })).error.code, -32602);
  assert.equal((await handleMcp({ jsonrpc: '2.0', id: 7, method: 'resources/list' })).error.code, -32601);
  assert.equal(await handleMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal((await handleMcp([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).error.code, -32600);
});

test('rate limiter counts per key and window, and says when to retry', () => {
  let now = 60000;
  const limit = createRateLimiter({ now: () => now });
  limit('a', { limit: 2 }); limit('a', { limit: 2 });
  assert.throws(() => limit('a', { limit: 2 }), (e) => e.status === 429 && e.retryAfter > 0);
  limit('b', { limit: 2 }); // other IP unaffected
  now += 60000;
  limit('a', { limit: 2 }); // new window
});

test('docs label live and disabled features plainly', () => {
  const d = apiDocs();
  assert.equal(d.endpoints.find((e) => e.path === '/api/v1/chat/completions').status, 'live');
  assert.equal(d.endpoints.find((e) => e.path === '/api/mcp').status, 'read_only');
  const off = d.disabled.map((x) => x.feature).join(' ');
  assert.match(off, /Web search/);
  assert.match(off, /Stripe/);
  assert.match(off, /Cross-account/);
  assert.equal(d.chains.length, 6);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { modelCompare, modelsCheapest, routePreviewBatch, sanitizeBroadCatalog } from '../lib/tools-catalog.js';
import { addressHistory, chainBlock, chainFees, ensResolve, tokenInfo } from '../lib/tools-chain.js';
import { checksumAddress, ensNamehash, functionSelector, keccak256Hex } from '../lib/tools-keccak.js';
import { _resetFxCache, fxConvert, hashTool, timeTool, unitConvert } from '../lib/tools-utils.js';
import { dnsLookup, parseRobots, parseSitemap, siteDiscovery } from '../lib/tools-web.js';
import { TOOLS } from '../lib/tools.js';
import { apiDocs } from '../lib/tools-docs.js';

const rpcMock = (answers) => async (url, init) => {
  const { method, params } = JSON.parse(init.body);
  const a = typeof answers[method] === 'function' ? answers[method](params, url) : answers[method];
  if (a === undefined) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: `no ${method}` } }), { status: 200 });
  if (a?.__error) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: 3, message: a.__error } }), { status: 200 });
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: a }), { status: 200 });
};
const word = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
const abiString = (s) => `0x${(32).toString(16).padStart(64, '0')}${s.length.toString(16).padStart(64, '0')}${Buffer.from(s).toString('hex').padEnd(64, '0')}`;

test('keccak-256 matches published vectors, selectors, namehash and EIP-55', () => {
  assert.equal(keccak256Hex(Buffer.alloc(0)), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccak256Hex(Buffer.from('abc')), '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  // Multi-block absorb (200 bytes > 136-byte rate), cross-checked with Foundry cast.
  assert.equal(keccak256Hex(Buffer.alloc(200, 0x61)), '0x96ea54061def936c4be90b518992fdc6f12f535068a256229aca54267b4d084d');
  assert.equal(functionSelector('transfer(address,uint256)'), '0xa9059cbb');
  assert.equal(ensNamehash(''), `0x${'0'.repeat(64)}`);
  assert.equal(ensNamehash('eth'), '0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae');
  assert.equal(checksumAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'), '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
});

test('hash tool: selector, checksum, sha256, strict inputs', () => {
  assert.equal(hashTool({ text: 'balanceOf(address)' }).function_selector, '0x70a08231');
  const nested = hashTool({ text: 'multicall((address,bytes)[])' });
  assert.equal(nested.function_selector, nested.hash.slice(0, 10), 'tuple signatures still get a selector');
  assert.equal(hashTool({ text: '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed' }).checksummed_address, '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
  assert.equal(hashTool({ text: 'abc', algorithm: 'sha256' }).hash, '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(hashTool({ hex: '0x' }).input_bytes, 0);
  assert.throws(() => hashTool({ text: 'a', hex: '0x00' }), /exactly one/);
  assert.throws(() => hashTool({ hex: '0x123' }), /even-length/);
  assert.throws(() => hashTool({ text: 'a', algorithm: 'sha3' }), /must be one of/);
});

test('unit conversion is exact and refuses cross-family prices', () => {
  assert.equal(unitConvert({ amount: '1.5', from: 'ether', to: 'wei' }).result, '1500000000000000000');
  assert.equal(unitConvert({ amount: '1', from: 'wei', to: 'ether' }).result, '0.000000000000000001');
  assert.equal(unitConvert({ amount: '2500000000', from: 'lamports', to: 'sol' }).result, '2.5');
  assert.equal(unitConvert({ amount: '1500000', from: 'raw', to: 'human', decimals: 6 }).result, '1.5');
  assert.equal(unitConvert({ amount: '0.1', from: 'gwei', to: 'wei' }).result, '100000000');
  assert.equal(unitConvert({ amount: '1.5', from: 'wei', to: 'gwei' }).is_integer_base_units, false);
  assert.throws(() => unitConvert({ amount: '1', from: 'ether', to: 'sol' }), /different unit families/);
  assert.throws(() => unitConvert({ amount: '1', from: 'raw', to: 'human' }), /decimals is required/);
  assert.throws(() => unitConvert({ amount: '1e18', from: 'wei', to: 'ether' }), /decimal string/);
  assert.throws(() => unitConvert({ amount: '-1', from: 'wei', to: 'ether' }), /decimal string/);
});

test('time: now, unix, ISO as UTC, timezone, impossible dates refused', () => {
  assert.equal(timeTool({}, { now: 0 }).utc, '1970-01-01T00:00:00.000Z');
  assert.equal(timeTool({ unix_seconds: 0 }).weekday_utc, 'Thursday');
  assert.equal(timeTool({ iso: '2026-12-17' }).utc, '2026-12-17T00:00:00.000Z');
  assert.equal(timeTool({ iso: '2026-12-17T05:00:00' }).utc, '2026-12-17T05:00:00.000Z', 'no offset means UTC');
  assert.match(timeTool({ unix_seconds: 0, timezone: 'Europe/London' }).in_timezone, /01:00:00/);
  assert.throws(() => timeTool({ iso: '2026-02-30' }), /not a real date/);
  assert.throws(() => timeTool({ timezone: 'Mars/Olympus' }), /IANA/);
  assert.throws(() => timeTool({ unix_seconds: 1, iso: '2026-01-01' }), /not both/);
  assert.throws(() => timeTool({ unix_seconds: '' }), /must be an integer/);
  assert.throws(() => timeTool({ unix_seconds: null }), /must be an integer/);
});

test('FX: daily reference rate, cache, 429 is a stop, unknown fiat refused', async () => {
  _resetFxCache();
  let calls = 0;
  const ok = { fetchFn: async () => { calls++; return new Response(JSON.stringify({ amount: 1, base: 'USD', date: '2026-12-16', rates: { IDR: 18412 } }), { status: 200 }); } };
  const r = await fxConvert({ amount: 2, from: 'usd', to: 'IDR' }, ok);
  assert.deepEqual([r.rate, r.converted, r.rate_date], [18412, 36824, '2026-12-16']);
  await fxConvert({ amount: 5, from: 'USD', to: 'IDR' }, ok);
  assert.equal(calls, 1, 'second call served from the hourly cache');
  assert.equal((await fxConvert({ amount: 3, from: 'EUR', to: 'EUR' })).rate, 1);

  let limited = 0;
  await assert.rejects(fxConvert({ amount: 1, from: 'USD', to: 'EUR' },
    { fetchFn: async () => { limited++; return new Response('slow down', { status: 429 }); } }),
  (e) => e.code === 'upstream_rate_limited');
  assert.equal(limited, 1, 'no retry after a provider 429');
  await assert.rejects(fxConvert({ amount: 1, from: 'USD', to: 'XXX' },
    { fetchFn: async () => new Response('{}', { status: 404 }) }), /no daily reference rate/);
  await assert.rejects(fxConvert({ amount: -1, from: 'USD', to: 'EUR' }), /amount/);
});

test('DNS goes to the fixed public endpoint and refuses internal names', async () => {
  let url = null;
  const r = await dnsLookup({ hostname: 'Example.COM.' }, {
    fetchFn: async (u) => { url = u; return new Response(JSON.stringify({ Status: 0, AD: true, Answer: [{ name: 'example.com', type: 1, TTL: 300, data: '93.184.216.34' }] }), { status: 200 }); },
  });
  assert.match(url, /^https:\/\/cloudflare-dns\.com\/dns-query\?name=example\.com&type=A$/);
  assert.equal(r.answers[0].data, '93.184.216.34');
  assert.equal(r.status, 'NOERROR');
  await assert.rejects(dnsLookup({ hostname: 'metadata.google.internal' }), /not a public name/);
  await assert.rejects(dnsLookup({ hostname: '169.254.169.254' }), /not an IP/);
  await assert.rejects(dnsLookup({ hostname: 'example.com', type: 'ANY' }), /must be one of/);
});

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

test('site discovery parses robots and sitemap, and refuses an internal sitemap', async () => {
  assert.deepEqual(parseRobots('User-agent: *\nDisallow: /x\nSitemap: https://example.com/s.xml # main\nCrawl-delay: 5').sitemaps,
    ['https://example.com/s.xml']);
  assert.equal(parseSitemap('<urlset><url><loc>https://example.com/a?x=1&amp;y=2</loc></url></urlset>').urls[0], 'https://example.com/a?x=1&y=2');

  const serve = (robots) => ({
    lookup: publicLookup,
    transport: async (url) => (url.pathname === '/robots.txt'
      ? { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from(robots) }
      : { status: 200, headers: { 'content-type': 'application/xml' }, body: Buffer.from('<urlset><url><loc>https://example.com/</loc></url><url><loc>https://example.com/docs</loc></url></urlset>') }),
  });
  const ok = await siteDiscovery({ url: 'https://example.com/some/page' }, serve('User-agent: *\nSitemap: https://example.com/s.xml'));
  assert.equal(ok.origin, 'https://example.com');
  assert.deepEqual(ok.sitemap.urls, ['https://example.com/', 'https://example.com/docs']);

  // A robots.txt pointing at cloud metadata is refused on the second fetch.
  const evil = await siteDiscovery({ url: 'https://example.com/' }, serve('Sitemap: http://169.254.169.254/latest/meta-data/'));
  assert.match(evil.sitemap.error, /url_blocked/);
  assert.deepEqual(evil.sitemap.urls, []);

  // An unreadable robots.txt is a result, and /sitemap.xml is still tried.
  const unreadable = await siteDiscovery({ url: 'https://example.com/' }, {
    lookup: publicLookup,
    transport: async (url) => (url.pathname === '/robots.txt'
      ? { status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.from('x') }
      : { status: 200, headers: { 'content-type': 'application/xml' }, body: Buffer.from('<urlset><url><loc>https://example.com/</loc></url></urlset>') }),
  });
  assert.match(unreadable.robots.error, /unsupported_content_type/);
  assert.deepEqual(unreadable.sitemap.urls, ['https://example.com/']);

  // But the guard's refusal of the origin itself is the answer, not a result.
  await assert.rejects(siteDiscovery({ url: 'http://169.254.169.254/' }, {
    lookup: publicLookup,
    transport: async () => { throw new Error('must not connect'); },
  }), (e) => e.code === 'url_blocked');
});

const model = (id, prompt, completion, extra = {}) => ({
  id, name: id, context_length: 128000,
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  pricing: { prompt: String(prompt), completion: String(completion) }, ...extra,
});
const CATALOG = sanitizeBroadCatalog([
  model('mistralai/mistral-small-3.2-24b-instruct', 0.0000001, 0.0000003),
  model('openai/gpt-4o-mini', 0.00000015, 0.0000006),
  model('anthropic/claude-sonnet-4.5', 0.000003, 0.000015, { context_length: 1000000 }),
  model('someone/tiny', 0.00000001, 0.00000002, { context_length: 8000 }),
], ['mistralai/mistral-small-3.2-24b-instruct', 'openai/gpt-4o-mini', 'anthropic/claude-sonnet-4.5']);

test('model compare, cheapest and batch preview stay price-honest', () => {
  const c = modelCompare(CATALOG, { ids: ['openai/gpt-4o-mini', 'anthropic/claude-sonnet-4.5', 'nope/none'], input_tokens: 10000, output_tokens: 2000 });
  assert.equal(c.cheapest_for_workload, 'openai/gpt-4o-mini');
  assert.equal(c.largest_context, 'anthropic/claude-sonnet-4.5');
  assert.deepEqual(c.missing_ids, ['nope/none']);
  assert.equal(c.models[0]._raw, undefined);
  assert.throws(() => modelCompare(CATALOG, { ids: ['a/b'] }), /2 to 5/);
  assert.throws(() => modelCompare(CATALOG, { ids: ['a/b', 'c/d'] }), /None of those ids/);

  // someone/tiny is cheapest per token but cannot hold 12000 tokens.
  const cheap = modelsCheapest(CATALOG, { input_tokens: 10000, output_tokens: 2000 });
  assert.ok(!cheap.models.some((m) => m.id === 'someone/tiny'));
  assert.equal(modelsCheapest(CATALOG, { input_tokens: 100, output_tokens: 100 }).models[0].id, 'someone/tiny');
  assert.equal(modelsCheapest(CATALOG, { completion_allowlisted: true }).models.every((m) => m.completion_allowlisted), true);

  const batch = routePreviewBatch(CATALOG, { prompts: ['hello there', 'Analyze this code and prove there is no race condition: ```js function f(){}```'] }, { VELTA_PAID_MODELS: '1', VELTA_UPSTREAM_FUNDED: '1' });
  assert.equal(batch.count, 2);
  assert.equal(batch.results[0].tier, 'fast');
  assert.equal(batch.results[1].tier, 'top');
  assert.equal(batch.stored, false);
  assert.ok(!JSON.stringify(batch).includes('hello there'), 'prompts are not echoed');
  assert.throws(() => routePreviewBatch(CATALOG, { prompts: Array(9).fill('x') }), /1 to 8/);
});

test('token info: ERC-20 from the contract, SPL mint, and non-tokens', async () => {
  const deps = { fetchFn: rpcMock({
    eth_getCode: '0x60016001',
    eth_call: ([{ data }]) => (data.startsWith('0x06fdde03') ? abiString('USD Coin')
      : data.startsWith('0x95d89b41') ? abiString('USDC')
        : data.startsWith('0x313ce567') ? word(6) : word(123456789)),
  }) };
  const t = await tokenInfo({ chain: 'ethereum', address: `0x${'a'.repeat(40)}` }, deps);
  assert.deepEqual([t.name, t.symbol, t.decimals, t.total_supply, t.looks_like_erc20], ['USD Coin', 'USDC', 6, '123.456789', true]);
  assert.match(t.note, /anyone can deploy a token called USDC/);

  const none = await tokenInfo({ chain: 'ethereum', address: `0x${'b'.repeat(40)}` },
    { fetchFn: rpcMock({ eth_getCode: '0x' }) });
  assert.equal(none.found, false);

  const mint = await tokenInfo({ chain: 'solana', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
    { fetchFn: rpcMock({ getAccountInfo: { context: { slot: 1 }, value: { owner: 'Tokenkeg', data: { program: 'spl-token', parsed: { type: 'mint', info: { decimals: 6, supply: '1500000', mintAuthority: 'MintAuth', freezeAuthority: null, isInitialized: true } } } } } }) });
  assert.deepEqual([mint.is_mint, mint.supply, mint.name, mint.mint_authority], [true, '1.5', null, 'MintAuth']);
});

test('fees and blocks on EVM and Solana, 429 stops the call', async () => {
  const fees = await chainFees({ chain: 'base' }, { fetchFn: rpcMock({
    eth_gasPrice: '0x2540be400', eth_maxPriorityFeePerGas: '0x3b9aca00',
    eth_getBlockByNumber: { number: '0x10', baseFeePerGas: '0x77359400' },
  }) });
  assert.deepEqual([fees.gas_price_gwei, fees.max_priority_fee_gwei, fees.base_fee_gwei], ['10', '1', '2']);

  const solFees = await chainFees({ chain: 'solana' }, { fetchFn: rpcMock({
    getRecentPrioritizationFees: [0, 0, 100, 500].map((f, i) => ({ slot: 10 + i, prioritizationFee: f })),
  }) });
  assert.equal(solFees.slots_sampled, 4);
  assert.equal(solFees.prioritization_fee_micro_lamports_per_cu.max, 500);

  const block = await chainBlock({ chain: 'ethereum', block: 16 }, { fetchFn: rpcMock({
    eth_getBlockByNumber: ([tag]) => (tag === '0x10' ? {
      number: '0x10', hash: `0x${'c'.repeat(64)}`, parentHash: `0x${'d'.repeat(64)}`,
      timestamp: '0x0', miner: `0x${'e'.repeat(40)}`, transactions: [`0x${'f'.repeat(64)}`],
      gasUsed: '0x5208', gasLimit: '0x1c9c380', size: '0x200',
    } : null),
  }) });
  assert.deepEqual([block.block_number, block.transaction_count, block.gas_used], [16, 1, 21000]);
  assert.equal((await chainBlock({ chain: 'ethereum', block: 99 },
    { fetchFn: rpcMock({ eth_getBlockByNumber: null }) })).found, false);

  const solBlock = await chainBlock({ chain: 'solana', block: 123 }, { fetchFn: rpcMock({
    getBlock: { blockHeight: 100, blockTime: 0, blockhash: 'Hash', parentSlot: 122, previousBlockhash: 'Prev', signatures: ['a', 'b'] },
  }) });
  assert.deepEqual([solBlock.slot, solBlock.transaction_count], [123, 2]);

  await assert.rejects(chainFees({ chain: 'base' },
    { fetchFn: async () => new Response('slow down', { status: 429 }) }),
  (e) => e.code === 'upstream_rate_limited');
});

test('address history: Ethereum and Solana only, others refused by name', async () => {
  const address = `0x${'a'.repeat(40)}`;
  const eth = await addressHistory({ chain: 'ethereum', address, limit: 2 }, {
    fetchFn: async (url) => {
      assert.match(url, /api\.routescan\.io\/v2\/network\/mainnet\/evm\/1\/address\//);
      return new Response(JSON.stringify({ items: [
        { id: `0x${'c'.repeat(64)}`, timestamp: '2026-12-16T21:25:23.000Z', blockNumber: 1, from: `0x${'b'.repeat(40)}`, to: address, value: '1500000000000000000', status: true, gasUsed: '21000' },
      ] }), { status: 200 });
    },
  });
  assert.deepEqual([eth.transactions[0].direction, eth.transactions[0].value_eth, eth.transactions[0].status], ['in', '1.5', 'success']);

  const sol = await addressHistory({ chain: 'solana', address: '11111111111111111111111111111111' },
    { fetchFn: rpcMock({ getSignaturesForAddress: [{ signature: 'sig', slot: 5, blockTime: 0, err: null, memo: null }] }) });
  assert.equal(sol.transactions[0].success, true);

  for (const chain of ['robinhood', 'base', 'arbitrum', 'bnb']) {
    await assert.rejects(addressHistory({ chain, address }), (e) => e.code === 'history_unavailable' && /API key/.test(e.message), chain);
  }
});

test('ENS forward, verified reverse, Unicode refused', async () => {
  const resolver = `0x${'1'.repeat(40)}`;
  const target = `0x${'a'.repeat(40)}`;
  const deps = { fetchFn: rpcMock({
    eth_call: ([{ to, data }]) => {
      if (data.startsWith('0x0178b8bf')) return word(BigInt(resolver));
      if (data.startsWith('0x3b3b57de')) return word(BigInt(target));
      if (data.startsWith('0x691f3431')) return abiString('vitalik.eth');
      return { __error: 'execution reverted' };
    },
  }) };
  const fwd = await ensResolve({ name: 'Vitalik.ETH' }, deps);
  assert.deepEqual([fwd.name, fwd.address, fwd.resolved], ['vitalik.eth', target, true]);
  const rev = await ensResolve({ address: target }, deps);
  assert.deepEqual([rev.name, rev.verified], ['vitalik.eth', true]);

  const unset = await ensResolve({ name: 'nobody-here.eth' },
    { fetchFn: rpcMock({ eth_call: word(0) }) });
  assert.equal(unset.resolved, false);
  await assert.rejects(ensResolve({ name: 'café.eth' }), /ENSIP-15/);
  await assert.rejects(ensResolve({ name: 'vitalik.com' }), /ASCII \.eth/);
  await assert.rejects(ensResolve({}), /exactly one/);
});

test('registry: 24 read-only tools, closed schemas, no search or model call, docs in sync', () => {
  assert.equal(TOOLS.length, 24);
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, 24);
  assert.ok(TOOLS.every((t) => t.inputSchema.additionalProperties === false && t.ratePerMinute > 0));
  assert.ok(!TOOLS.some((t) => /search|ask_model|completion|send|sign|pay|job/i.test(t.name)));
  const d = apiDocs();
  assert.deepEqual(d.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  assert.match(d.endpoints.find((e) => e.path === '/api/tools/<name>').description, /velta_ens_resolve/);
  const off = d.disabled.map((x) => x.feature).join(' ');
  assert.match(off, /Address history on Robinhood/);
  assert.match(off, /Async jobs/);
  assert.doesNotMatch(off, /ask_model/);
  assert.match(d.endpoints.find((e) => e.path === '/api/mcp').description, /velta_ask_model/);
});

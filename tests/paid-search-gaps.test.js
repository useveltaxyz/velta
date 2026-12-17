import test from 'node:test';
import assert from 'node:assert/strict';
import { meteredCompletion } from '../lib/metered.js';
import {
  accountDailyCapMicro, assertPaidModelCallable, configStatus, DEFAULT_TIERS, FEE,
  isUpstreamUnfunded, maxRequestMicro, publicCatalog, sanitizeCatalog, webSearchConfig,
} from '../lib/policy.js';
import { parseBraveResults, parseTavilyResults, webSearch, webSearchStatus } from '../lib/tools-web.js';

// Gaps 4+5: paid routing/pricing ready but honestly unavailable while the
// upstream is unfunded (fee 0 forever, no credits bought, upstream always
// mocked here), and web search provider abstraction default OFF.

const PAID = Object.values(DEFAULT_TIERS).flat();

test('gap4: named paid model while unfunded fails honestly, alias/free pass', () => {
  for (const env of [{}, { VELTA_PAID_MODELS: '1' }, { VELTA_UPSTREAM_FUNDED: '1' }]) {
    assert.throws(() => assertPaidModelCallable('openai/gpt-4o-mini', env, PAID),
      (e) => e.status === 503 && e.code === 'paid_models_unavailable'
        && /not funded/.test(e.message) && /nothing was charged/.test(e.message)
        && /velta\/auto/.test(e.message));
  }
  const funded = { VELTA_PAID_MODELS: '1', VELTA_UPSTREAM_FUNDED: '1' };
  assertPaidModelCallable('openai/gpt-4o-mini', funded, PAID); // both flags: callable
  assertPaidModelCallable('velta/auto', {}, PAID); // alias routes free
  assertPaidModelCallable('velta/auto:top', {}, PAID);
  assertPaidModelCallable('z-ai/glm-5.3:free', {}, PAID);
  assertPaidModelCallable('unknown/model', {}, PAID); // validateCompletion owns this error
  assertPaidModelCallable(undefined, {}, PAID);
});

test('gap4: pricing table is live-catalog pass-through, fee 0, aliases show tiers', () => {
  const raw = [
    { id: 'openai/gpt-4o-mini', name: 'GPT-4o mini', context_length: 128000, pricing: { prompt: '0.00000015', completion: '0.0000006' } },
    { id: 'openai/gpt-4.1', name: 'GPT-4.1', context_length: 1047576, pricing: { prompt: '0.000002', completion: '0.000008' } },
    { id: 'broken/model', pricing: { prompt: '-1', completion: '0.1' } },
  ];
  const catalog = sanitizeCatalog(raw, PAID);
  assert.deepEqual(catalog.map((m) => m.id), ['openai/gpt-4o-mini', 'openai/gpt-4.1']); // sentinel dropped
  const tiers = { fast: ['openai/gpt-4o-mini'], mid: ['openai/gpt-4.1'], top: ['openai/gpt-4.1'] };
  const pub = publicCatalog(catalog, { tiers, paidEnabled: false });
  const alias = pub.find((m) => m.id === 'velta/auto:cheap');
  assert.equal(alias.routes_to_tier, 'fast');
  assert.deepEqual(alias.tier_models, tiers);
  assert.equal(alias.velta_fee, 0);
  const mini = pub.find((m) => m.id === 'openai/gpt-4o-mini');
  assert.equal(mini.pricing.prompt_per_token, 0.00000015);
  assert.equal(mini.pricing.prompt_per_1m, 0.15);
  assert.equal(mini.pricing.completion_per_1m, 0.6);
  assert.equal(mini.pricing.prompt_per_1m, mini.pricing.upstream_prompt_per_1m);
  assert.equal(mini.pricing.velta_fee_per_1m, 0);
  assert.equal(mini.free, false);
  assert.match(mini.pricing_source, /OpenRouter public model list/);
  assert.equal(FEE, 0);
});

test('gap4: caps fail closed to defaults, never unlimited', () => {
  assert.equal(maxRequestMicro({}), 2_000_000);
  assert.equal(accountDailyCapMicro({}), 5_000_000);
  for (const bad of ['0', '-1', 'unlimited', '']) {
    assert.equal(maxRequestMicro({ VELTA_MAX_REQUEST_USD: bad }), 2_000_000);
    assert.equal(accountDailyCapMicro({ VELTA_ACCOUNT_DAILY_CAP_USD: bad }), 5_000_000);
  }
  assert.equal(maxRequestMicro({ VELTA_MAX_REQUEST_USD: '9999' }), 100_000_000); // ceiling $100
  assert.equal(accountDailyCapMicro({ VELTA_ACCOUNT_DAILY_CAP_USD: '9999' }), 1000_000_000);
});

function mockStore() {
  const s = { balance: 1_000_000, refunds: [], receipts: [] };
  const held = new Map();
  return {
    s,
    store: {
      rateLimit: async () => ({ allowed: true, retryAfter: 60 }),
      loopCount: async () => 0,
      reserve: async (a) => { held.set(a.id, a.amount); s.balance -= a.amount; return { ok: true }; },
      refund: async (id, reason) => { s.balance += held.get(id) || 0; held.delete(id); s.refunds.push(reason); return true; },
      settle: async (a) => { s.receipts.push(a); return true; },
    },
  };
}
const paidCatalog = [{ id: 'test/cheap', name: 'Cheap', context_length: 100000, pricing: { prompt: 0.000001, completion: 0.000002, request: 0 } }];
let seq = 0;
const base = (m, over = {}) => ({
  user: { id: 'u1' }, key: { id: 'k1', name: 't', agent_id: null },
  body: { model: 'test/cheap', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 },
  store: m.store, catalog: paidCatalog, allowed: ['test/cheap'],
  tiers: { fast: ['test/cheap'], mid: ['test/cheap'], top: ['test/cheap'] },
  makeId: (p) => p + (++seq),
  limits: { keyPerMinute: 100, userPerMinute: 100, loopLimit: 20, maxRequestMicro: 2_000_000 },
  ...over,
});

test('gap4: upstream 402 insufficient credits -> upstream_unfunded, full refund, no charge', async () => {
  assert.equal(isUpstreamUnfunded(402, ''), true);
  assert.equal(isUpstreamUnfunded(500, 'Insufficient credits. Add more using https://openrouter.ai/settings/credits'), true);
  assert.equal(isUpstreamUnfunded(429, 'rate limited'), false);
  const m = mockStore();
  await assert.rejects(meteredCompletion(base(m, {
    fetchUpstream: async () => ({ ok: false, status: 402, data: null, message: 'Insufficient credits' }),
  })), (e) => e.status === 503 && e.code === 'upstream_unfunded' && /refunded in full/.test(e.message));
  assert.equal(m.s.balance, 1_000_000);
  assert.deepEqual(m.s.refunds, ['upstream_unfunded']);
  assert.equal(m.s.receipts.length, 0);

  // Streaming initial failure maps the same way.
  const m2 = mockStore();
  await assert.rejects(meteredCompletion(base(m2, {
    body: { model: 'test/cheap', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10, stream: true },
    fetchUpstreamStream: async () => ({ ok: false, status: 402, body: null, message: 'Insufficient credits' }),
  })), (e) => e.code === 'upstream_unfunded');
  assert.equal(m2.s.balance, 1_000_000);
});

test('gap5: search default off, no provider request; config matrix honest', async () => {
  assert.deepEqual(
    [webSearchConfig({}).available, webSearchConfig({ VELTA_WEB_SEARCH: '1' }).available,
     webSearchConfig({ VELTA_WEB_SEARCH: '1', VELTA_WEB_SEARCH_PROVIDER: 'tavily' }).available,
     webSearchConfig({ VELTA_WEB_SEARCH: '1', VELTA_WEB_SEARCH_PROVIDER: 'tavily', TAVILY_API_KEY: 'x' }).available,
     webSearchConfig({ VELTA_WEB_SEARCH: '1', VELTA_WEB_SEARCH_PROVIDER: 'brave' }).available,
     webSearchConfig({ VELTA_WEB_SEARCH: '1', VELTA_WEB_SEARCH_PROVIDER: 'nope' }).available],
    [false, true, false, true, false, false]);
  assert.equal(configStatus({}).webSearchEnabled, false);
  assert.equal(webSearchStatus({}).available, false);
  assert.match(webSearchStatus({}).reason, /403 from production egress/);
  let calls = 0;
  await assert.rejects(webSearch({ query: 'hi' }, { env: {}, fetchFn: async () => { calls++; } }),
    (e) => e.status === 503 && e.code === 'search_disabled');
  assert.equal(calls, 0); // disabled means no provider request at all
});

test('gap5: tavily/brave providers parse, key sent server-side only, never echoed', async () => {
  const seen = [];
  const tavily = await webSearch({ query: 'velta gap test tavily', max_results: 2 }, {
    env: { VELTA_WEB_SEARCH: '1', VELTA_WEB_SEARCH_PROVIDER: 'tavily', TAVILY_API_KEY: 'tvly-secret-test' },
    fetchFn: async (url, opts) => {
      seen.push([url, opts]);
      return { ok: true, status: 200, text: async () => JSON.stringify({ results: [
        { title: 'A <b>page</b>', url: 'https://example.com/a', content: 'snippet a' },
        { title: 'Bad', url: 'javascript:alert(1)', content: 'x' },
      ] }) };
    },
  });
  assert.equal(tavily.provider_id, 'tavily');
  assert.deepEqual(tavily.results, [{ title: 'A page', url: 'https://example.com/a', snippet: 'snippet a' }]);
  assert.equal(seen[0][0], 'https://api.tavily.com/search');
  assert.equal(seen[0][1].headers.authorization, 'Bearer tvly-secret-test');
  assert.doesNotMatch(JSON.stringify(tavily), /tvly-secret/);

  const brave = await webSearch({ query: 'velta gap test brave' }, {
    env: { VELTA_WEB_SEARCH: '1', VELTA_WEB_SEARCH_PROVIDER: 'brave', BRAVE_SEARCH_API_KEY: 'brave-secret-test' },
    fetchFn: async (url, opts) => {
      assert.match(url, /^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?q=/);
      assert.equal(opts.headers['x-subscription-token'], 'brave-secret-test');
      return { ok: true, status: 200, text: async () => JSON.stringify({ web: { results: [
        { title: 'B page', url: 'https://example.org/b', description: 'snippet b' }] } }) };
    },
  });
  assert.deepEqual(brave.results, [{ title: 'B page', url: 'https://example.org/b', snippet: 'snippet b' }]);
  assert.doesNotMatch(JSON.stringify(brave), /brave-secret/);

  assert.deepEqual(parseTavilyResults(null), []);
  assert.deepEqual(parseBraveResults({}), []);
  // Provider 403 (the production DDG case) and 429 fail honestly, one call.
  for (const status of [403, 429]) {
    let n = 0;
    await assert.rejects(webSearch({ query: `velta gap ${status}` }, {
      env: { VELTA_WEB_SEARCH: '1' }, noCache: true,
      fetchFn: async () => { n++; return { ok: false, status, text: async () => 'blocked' }; },
    }), (e) => e.code === 'search_unavailable' && new RegExp(String(status)).test(e.message));
    assert.equal(n, 1);
  }
});

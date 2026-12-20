import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { meteredCompletion } from '../lib/metered.js';
import {
  actualCostMicro, configStatus, FEE, paidModelsEnabled, publicCatalog,
  reservationMicro, sanitizeFreeCatalog, streamingEnabled,
} from '../lib/policy.js';
import { parseDuckDuckGoLite, webSearch, WEB_SEARCH } from '../lib/tools-web.js';

// Gaps 1-4 (core): money-balance wiring fail-closed, paid routing behind a
// funded-upstream flag, exact-cost pass-through with fee 0 forever,
// streaming settlement, keyless web search. Upstream is always a mock here:
// no paid call is made and no credit is bought by these tests.

const paidCatalog = [
  { id: 'test/cheap', name: 'Cheap', context_length: 100000, pricing: { prompt: 0.000001, completion: 0.000002, request: 0 } },
  { id: 'test/top', name: 'Top', context_length: 100000, pricing: { prompt: 0.00001, completion: 0.00003, request: 0.0001 } },
];
const freeCatalog = sanitizeFreeCatalog([
  { id: 'z-ai/glm-5.3:free', name: 'GLM free', context_length: 100000, pricing: { prompt: '0', completion: '0' } },
]);
const tiers = { fast: ['test/cheap'], mid: ['test/cheap', 'test/top'], top: ['test/top'] };
const body = { model: 'test/cheap', messages: [{ role: 'user', content: 'hello' }], max_tokens: 100 };

function mock({ balance = 1_000_000 } = {}) {
  const s = { balance, reserved: 0, spent: 0, reservations: new Map(), receipts: [], refunds: [] };
  const store = {
    rateLimit: async () => ({ allowed: true, retryAfter: 60 }),
    loopCount: async () => 0,
    reserve: async (a) => {
      if (s.balance < a.amount) return { ok: false, code: 'insufficient_balance' };
      s.balance -= a.amount; s.reserved += a.amount;
      s.reservations.set(a.id, { ...a, status: 'held' });
      return { ok: true };
    },
    refund: async (id, reason) => {
      const x = s.reservations.get(id); if (!x || x.status !== 'held') return false;
      s.balance += x.amount; s.reserved -= x.amount; x.status = 'refunded'; s.refunds.push(reason);
      return true;
    },
    settle: async (a) => {
      const x = s.reservations.get(a.reservationId);
      if (!x || x.status !== 'held' || a.cost > x.amount) return false;
      s.balance += x.amount - a.cost; s.reserved -= x.amount; s.spent += a.cost;
      x.status = 'settled'; s.receipts.push(a);
      return true;
    },
  };
  return { s, store };
}
let seq = 0;
const base = (m, over = {}) => ({
  user: { id: 'u1' }, key: { id: 'k1', name: 'test', agent_id: null }, body,
  store: m.store, catalog: paidCatalog, allowed: paidCatalog.map((x) => x.id), tiers,
  makeId: (p) => p + (++seq),
  limits: { keyPerMinute: 100, userPerMinute: 100, loopLimit: 20, maxRequestMicro: 2_000_000 },
  fetchUpstream: async () => ({ ok: true, status: 200, data: { model: 'test/cheap', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.00002 } } }),
  ...over,
});
const sse = (chunks) => (async function* () { for (const c of chunks) yield c; })();
const chunk = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
async function readAll(stream) {
  const reader = stream.getReader(), dec = new TextDecoder();
  let out = '';
  for (;;) { const { done, value } = await reader.read(); if (done) break; out += dec.decode(value); }
  return out;
}

test('fee is 0 forever and paid models need both flags', () => {
  assert.equal(FEE, 0);
  assert.equal(paidModelsEnabled({}), false);
  assert.equal(paidModelsEnabled({ VELTA_PAID_MODELS: '1' }), false);
  assert.equal(paidModelsEnabled({ VELTA_UPSTREAM_FUNDED: '1' }), false);
  assert.equal(paidModelsEnabled({ VELTA_PAID_MODELS: '1', VELTA_UPSTREAM_FUNDED: '1' }), true);
  const live = configStatus({ DATABASE_URL: 'x', SESSION_SECRET: 'x', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x', OPENROUTER_API_KEY: 'x', APP_URL: 'https://x', VELTA_KILL_SWITCH: '0' });
  assert.equal(live.fee, 0);
  assert.equal(live.freeModelsOnly, true);
  assert.equal(live.paidModelsEnabled, false);
  assert.equal(live.paymentsEnabled, false);
  assert.equal(live.topupsEnabled, false);
  assert.equal(live.moneyBalanceEnabled, false);
  assert.equal(live.streamingEnabled, true);
  assert.equal(live.webSearchEnabled, false);
  assert.equal(streamingEnabled({ VELTA_STREAMING: '0' }), false);
  assert.equal(configStatus({ VELTA_STREAMING: '0' }).streamingEnabled, false);
});

test('exact-cost accounting: charged == upstream, fee identically 0', () => {
  const catalog = paidCatalog;
  // Upstream-reported cost is authoritative.
  let a = actualCostMicro({ usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.00002 }, usedModel: 'test/cheap', catalog, reserved: 5000 });
  assert.deepEqual([a.cost, a.upstreamMicro, a.feeMicro, a.costSource], [20, 20, 0, 'upstream_usage_cost']);
  // No upstream cost: recomputed from tokens at exact catalog prices.
  a = actualCostMicro({ usage: { prompt_tokens: 1000, completion_tokens: 500 }, usedModel: 'test/top', catalog, reserved: 100000 });
  assert.equal(a.cost, 1000 * 10 + 500 * 30 + 100); // micro: prompt/completion/request, no markup
  assert.equal(a.feeMicro, 0);
  assert.equal(a.costSource, 'catalog_pricing_x_tokens');
  // Sub-micro dust rounds up to one micro, never more.
  a = actualCostMicro({ usage: { cost: 0.0000004 }, usedModel: 'test/cheap', catalog, reserved: 5000 });
  assert.equal(a.cost, 1);
  // Zero upstream cost charges zero (no minimum, no fee).
  a = actualCostMicro({ usage: { cost: 0, prompt_tokens: 3, completion_tokens: 1 }, usedModel: 'test/cheap', catalog, reserved: 5000 });
  assert.equal(a.cost, 0);
  // Cost above the hold is capped at the hold; operator absorbs the rest.
  a = actualCostMicro({ usage: { cost: 0.01 }, usedModel: 'test/cheap', catalog, reserved: 5000 });
  assert.equal(a.cost, 5000);
  assert.equal(a.upstreamMicro, 10000);
  // Missing usage keeps the hold rather than inventing a charge.
  a = actualCostMicro({ usage: {}, usedModel: 'test/cheap', catalog, reserved: 5000 });
  assert.deepEqual([a.cost, a.usageMissing], [5000, true]);
  // Free model: always $0.
  a = actualCostMicro({ usage: { cost: 0, prompt_tokens: 9, completion_tokens: 9 }, usedModel: 'z-ai/glm-5.3:free', catalog: freeCatalog, reserved: 0 });
  assert.deepEqual([a.cost, a.feeMicro], [0, 0]);
  // Public catalog prices are upstream prices, velta fee shown as 0.
  const pub = publicCatalog(paidCatalog).find((m) => m.id === 'test/top');
  assert.equal(pub.pricing.prompt_per_1m, pub.pricing.upstream_prompt_per_1m);
  assert.equal(pub.pricing.completion_per_1m, pub.pricing.upstream_completion_per_1m);
  assert.equal(pub.pricing.velta_fee_per_1m, 0);
});

test('paid routing (mock upstream): worst-case hold, exact settle, remainder refunded', async () => {
  const m = mock();
  const r = await meteredCompletion(base(m, {
    body: { model: 'velta/auto:top', messages: [{ role: 'user', content: 'plan a strategy and compare risks' }], max_tokens: 100 },
    fetchUpstream: async (p) => {
      assert.equal(p.model, 'test/top');
      assert.equal(p.stream, false);
      return { ok: true, status: 200, data: { model: 'test/top', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 50, completion_tokens: 20, cost: 0.0011 } } };
    },
  }));
  assert.equal(r.data.velta.charged_usd, 0.0011);
  assert.equal(r.data.velta.upstream_cost_usd, 0.0011);
  assert.equal(r.data.velta.fee_usd, 0);
  assert.ok(r.data.velta.reserved_usd > 0.0011);
  assert.equal(r.data.velta.refunded_usd, r.data.velta.reserved_usd - 0.0011);
  assert.equal(m.s.balance, 1_000_000 - 1100); // exact upstream cost only
  assert.equal(m.s.reserved, 0);
  assert.equal(r.headers['x-velta-fee'], '0');
});

test('paid caps: max-request ceiling and balance hold bind before upstream', async () => {
  const m = mock({ balance: 100 });
  let calls = 0;
  const fetchUpstream = async () => { calls++; return { ok: true, status: 200, data: {} }; };
  await assert.rejects(meteredCompletion(base(m, { fetchUpstream })), (e) => e.code === 'insufficient_balance');
  const m2 = mock();
  await assert.rejects(
    meteredCompletion(base(m2, { fetchUpstream, limits: { keyPerMinute: 100, userPerMinute: 100, loopLimit: 20, maxRequestMicro: 10 } })),
    (e) => e.code === 'request_too_expensive');
  assert.equal(calls, 0);
  assert.ok(reservationMicro({ messages: body.messages, maxTokens: 100, models: ['test/top'], catalog: paidCatalog }) > 10);
});

test('streaming free model: chunks forwarded, $0 settle, velta event before DONE', async () => {
  const m = mock({ balance: 0 });
  const r = await meteredCompletion(base(m, {
    body: { model: 'velta/auto', messages: [{ role: 'user', content: 'hi' }], max_tokens: 16, stream: true },
    catalog: freeCatalog, allowed: freeCatalog.map((x) => x.id),
    tiers: { fast: ['z-ai/glm-5.3:free'], mid: ['z-ai/glm-5.3:free'], top: ['z-ai/glm-5.3:free'] },
    fetchUpstreamStream: async (p) => {
      assert.equal(p.stream, true);
      assert.deepEqual(p.usage, { include: true });
      return { ok: true, status: 200, body: sse([
        chunk({ model: 'z-ai/glm-5.3:free', choices: [{ delta: { content: 'o' } }] }),
        chunk({ model: 'z-ai/glm-5.3:free', choices: [{ delta: { content: 'k' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0 } }),
        'data: [DONE]\n\n',
      ]) };
    },
  }));
  assert.match(r.headers['content-type'], /text\/event-stream/);
  const text = await readAll(r.stream);
  assert.match(text, /"content":"o"/);
  assert.match(text, /"content":"k"/);
  const veltaAt = text.indexOf('"velta"'), doneAt = text.indexOf('[DONE]');
  assert.ok(veltaAt > 0 && veltaAt < doneAt);
  assert.match(text, /"cost_usd":0/);
  assert.match(text, /"fee_usd":0/);
  assert.equal(m.s.balance, 0);
  assert.equal(m.s.receipts[0].cost, 0);
});

test('streaming paid (mock): reserve max, settle actual, refund remainder', async () => {
  const m = mock();
  const r = await meteredCompletion(base(m, {
    body: { ...body, stream: true },
    fetchUpstreamStream: async () => ({ ok: true, status: 200, body: sse([
      chunk({ model: 'test/cheap', choices: [{ delta: { content: 'hello ' } }] }),
      chunk({ model: 'test/cheap', choices: [{ delta: { content: 'world' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.00002 } }),
      'data: [DONE]\n\n',
    ]) }),
  }));
  const text = await readAll(r.stream);
  assert.match(text, /"charged_usd":0\.00002/);
  assert.match(text, /"fee_usd":0/);
  assert.equal(m.s.balance, 1_000_000 - 20);
  assert.equal(m.s.reserved, 0);
  assert.equal(m.s.receipts.length, 1);
});

test('streaming abort: before content refunds, after content without usage keeps hold', async () => {
  // Downstream cancel before any content.
  const m1 = mock();
  let release1;
  const body1 = (async function* () { yield chunk({ model: 'test/cheap', choices: [{ delta: {} }] }); await new Promise((r) => { release1 = r; }); yield chunk({ model: 'test/cheap', choices: [{ delta: { content: 'late' } }] }); })();
  const r1 = await meteredCompletion(base(m1, {
    body: { ...body, stream: true },
    fetchUpstreamStream: async () => ({ ok: true, status: 200, body: body1 }),
  }));
  const reader1 = r1.stream.getReader();
  await reader1.read();
  await reader1.cancel();
  release1();
  assert.equal(m1.s.balance, 1_000_000);
  assert.equal(m1.s.reserved, 0);
  assert.equal(m1.s.receipts.length, 0);

  // Downstream cancel after content, no usage chunk: hold kept, not invented.
  const m2 = mock();
  let release2;
  const body2 = (async function* () { yield chunk({ model: 'test/cheap', choices: [{ delta: { content: 'partial answer' } }] }); await new Promise((r) => { release2 = r; }); })();
  const r2 = await meteredCompletion(base(m2, {
    body: { ...body, stream: true },
    fetchUpstreamStream: async () => ({ ok: true, status: 200, body: body2 }),
  }));
  const reader2 = r2.stream.getReader();
  await reader2.read();
  const held = m2.s.reserved;
  assert.ok(held > 0);
  await reader2.cancel();
  release2();
  assert.equal(m2.s.reserved, 0);
  assert.equal(m2.s.receipts.length, 1);
  assert.equal(m2.s.receipts[0].cost, held);
  assert.equal(m2.s.balance, 1_000_000 - held);
});

test('streaming upstream failure and model mismatch refund, mismatch never forwarded', async () => {
  const m1 = mock();
  await assert.rejects(meteredCompletion(base(m1, {
    body: { ...body, stream: true },
    fetchUpstreamStream: async () => ({ ok: false, status: 502, body: null, message: 'down' }),
  })), /no charge/);
  assert.equal(m1.s.balance, 1_000_000);

  const m2 = mock();
  const r = await meteredCompletion(base(m2, {
    body: { ...body, stream: true },
    fetchUpstreamStream: async () => ({ ok: true, status: 200, body: sse([
      chunk({ model: 'evil/model', choices: [{ delta: { content: 'secret' } }] }),
      'data: [DONE]\n\n',
    ]) }),
  }));
  const text = await readAll(r.stream);
  assert.doesNotMatch(text, /secret/);
  assert.match(text, /upstream_model_mismatch/);
  assert.equal(m2.s.balance, 1_000_000);
  assert.equal(m2.s.receipts.length, 0);

  const m3 = mock();
  await assert.rejects(meteredCompletion(base(m3, {
    body: { ...body, stream: true },
    limits: { keyPerMinute: 100, userPerMinute: 100, loopLimit: 20, maxRequestMicro: 0, streamingEnabled: false },
    fetchUpstreamStream: async () => { throw new Error('must not be called'); },
  })), (e) => e.code === 'streaming_disabled');
  assert.equal(m3.s.balance, 1_000_000);
});

const DDG_FIXTURE = `<table>
<tr><td>1.&nbsp;</td><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpage&amp;rut=abc" class='result-link'>Example <b>Page</b></a></td></tr>
<tr><td>&nbsp;</td><td class='result-snippet'>A snippet about <b>examples</b> &amp; things.</td></tr>
<tr><td>2.&nbsp;</td><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fopenrouter.ai%2Fcollections%2Ffree-models&amp;rut=def" class='result-link'>Free AI Models</a></td></tr>
<tr><td>&nbsp;</td><td class='result-snippet'>Free models list.</td></tr>
</table>`;

test('web search: parse, unwrap, cache, block page fails honestly', async () => {
  // Default OFF pending deploy verification (prod egress 403, 2026-12-17).
  assert.equal(WEB_SEARCH.available, false);
  const env = { VELTA_WEB_SEARCH: '1', VELTA_WEB_SEARCH_PROVIDER: 'ddg-lite' };
  const parsed = parseDuckDuckGoLite(DDG_FIXTURE, 8);
  assert.deepEqual(parsed.map((r) => r.url), ['https://example.com/page', 'https://openrouter.ai/collections/free-models']);
  assert.equal(parsed[0].title, 'Example Page');
  assert.match(parsed[0].snippet, /examples & things/);

  let calls = 0;
  const fetchFn = async (url, opts) => {
    calls++;
    assert.match(url, /^https:\/\/lite\.duckduckgo\.com\/lite\/\?q=/);
    assert.match(opts.headers['user-agent'], /VeltaSearch/);
    return { ok: true, status: 200, text: async () => DDG_FIXTURE };
  };
  const r = await webSearch({ query: 'example page', max_results: 2 }, { fetchFn, env });
  assert.equal(r.results.length, 2);
  assert.equal(r.cached, false);
  const again = await webSearch({ query: 'example page', max_results: 2 }, { fetchFn, env });
  assert.equal(again.cached, true);
  assert.equal(calls, 1);

  await assert.rejects(
    webSearch({ query: 'blocked query xyz' }, { env, fetchFn: async () => ({ ok: true, status: 200, text: async () => '<html>anomaly captcha</html>' }), noCache: true }),
    (e) => e.code === 'search_unavailable');
  const none = await webSearch({ query: 'no such thing xyz' }, {
    env, fetchFn: async () => ({ ok: true, status: 200, text: async () => '<html>No results.</html>' }), noCache: true,
  });
  assert.deepEqual(none.results, []);
  await assert.rejects(webSearch({ query: 'x', max_results: 99 }, { fetchFn, env }), (e) => e.code === 'invalid_request');
  await assert.rejects(webSearch({ query: 'x', url: 'https://evil.example' }, { fetchFn, env }), (e) => e.code === 'invalid_request');
});

test('top-up intake and balance wiring are fail-closed in the routes', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  for (const f of ['app/api/billing/topup/route.js', 'app/api/billing/checkout/route.js', 'app/api/deposit/usdc/route.js']) {
    assert.match(read(f), /paymentsDisabled/);
  }
  const core = read('lib/core.js');
  assert.match(core, /deposit_address: null/);
  assert.match(core, /accepts_money: false/);
  assert.match(core, /test_credits_no_cash_value/);
  assert.doesNotMatch(core, /0x[0-9a-fA-F]{40}/); // no invented deposit address
  assert.match(read('app/api/balance/route.js'), /balanceFor/);
  assert.match(read('app/api/me/route.js'), /balance: await balanceFor/);
  assert.match(read('app/api/operator/test-credits/route.js'), /test_credits_no_cash_value/);
  const page = read('app/app/page.jsx');
  assert.match(page, /No top-ups, by design/);
  assert.match(page, /\/api\/operator\/test-credits/);
  assert.match(page, /Stream the answer/);
});

test('sponsor pool size: off unless set, capped at $1,000', async () => {
  const { sponsorDailyMicro } = await import('../lib/policy.js');
  assert.equal(sponsorDailyMicro({}), 0);
  assert.equal(sponsorDailyMicro({ VELTA_SPONSOR_DAILY_USD: '0' }), 0);
  assert.equal(sponsorDailyMicro({ VELTA_SPONSOR_DAILY_USD: 'abc' }), 0);
  assert.equal(sponsorDailyMicro({ VELTA_SPONSOR_DAILY_USD: '2' }), 2000000);
  assert.equal(sponsorDailyMicro({ VELTA_SPONSOR_DAILY_USD: '99999' }), 1000000000);
});

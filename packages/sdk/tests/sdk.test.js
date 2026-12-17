import test from 'node:test';
import assert from 'node:assert/strict';
import { VeltaClient, VeltaError, DEFAULT_BASE_URL, DEFAULT_ENDPOINTS } from '../src/index.js';

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = handler(url, init, calls.length) || {};
    const status = r.status ?? 200;
    return { ok: status < 400, status,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? (r.contentType || 'application/json') : null) },
      text: async () => r.text ?? JSON.stringify(r.json ?? {}) };
  };
  fn.calls = calls;
  return fn;
}

test('status and models hit existing public endpoints without auth', async () => {
  const f = mockFetch((url) => url.endsWith('/api/status')
    ? { json: { private_beta: true } }
    : { json: { object: 'list', private_beta: true, data: [{ id: 'm1' }] } });
  const c = new VeltaClient({ fetch: f, apiKey: 'test-key' });
  assert.equal((await c.status()).private_beta, true);
  assert.equal((await c.models()).data[0].id, 'm1');
  assert.equal(f.calls[0].url, DEFAULT_BASE_URL + '/api/status');
  assert.equal(f.calls[1].url, DEFAULT_BASE_URL + '/api/v1/models');
  assert.equal(f.calls[0].init.headers.Authorization, undefined);
});

test('chat sends Bearer key, body as-is, idempotency header', async () => {
  const f = mockFetch(() => ({ json: { choices: [{ message: { content: 'hi' } }] } }));
  const c = new VeltaClient({ fetch: f, apiKey: 'test-key' });
  const out = await c.chat({ model: 'm1', messages: [{ role: 'user', content: 'yo' }], temperature: 0.2 },
    { idempotencyKey: 'idem-1' });
  assert.equal(out.choices[0].message.content, 'hi');
  assert.equal(f.calls[0].url, DEFAULT_BASE_URL + '/api/v1/chat/completions');
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer test-key');
  assert.equal(f.calls[0].init.headers['Idempotency-Key'], 'idem-1');
  assert.equal(f.calls[0].body.temperature, 0.2);
});

test('chatText builds messages and extracts text', async () => {
  const f = mockFetch(() => ({ json: { choices: [{ message: { content: 'answer' } }] } }));
  const c = new VeltaClient({ fetch: f, apiKey: 'k' });
  assert.equal(await c.chatText('q', { model: 'm1', system: 'be brief' }), 'answer');
  assert.deepEqual(f.calls[0].body.messages.map((m) => m.role), ['system', 'user']);
});

test('chat without key or messages fails before any request', async () => {
  const f = mockFetch(() => ({}));
  assert.throws(() => new VeltaClient({ fetch: f }).chat({ messages: [{ role: 'user', content: 'x' }] }),
    (e) => e instanceof VeltaError && e.code === 'missing_api_key');
  assert.throws(() => new VeltaClient({ fetch: f, apiKey: 'k' }).chat({}), /messages/);
  assert.equal(f.calls.length, 0);
});

test('kill switch 503 surfaces as VeltaError with server code', async () => {
  const f = mockFetch(() => ({ status: 503, json: { error: { code: 'completions_disabled', message: 'Model calls are temporarily disabled by the operator' } } }));
  const c = new VeltaClient({ fetch: f, apiKey: 'k' });
  await assert.rejects(c.chat({ messages: [{ role: 'user', content: 'x' }] }),
    (e) => e instanceof VeltaError && e.status === 503 && e.code === 'completions_disabled');
});

test('routePreview path is configurable and schema is passed through', async () => {
  const f = mockFetch(() => ({ json: { whatever: 'server says' } }));
  const c = new VeltaClient({ fetch: f, apiKey: 'k', endpoints: { routePreview: '/api/preview/v2' } });
  assert.equal((await c.routePreview({ model: 'm1' })).whatever, 'server says');
  assert.equal(f.calls[0].url, DEFAULT_BASE_URL + '/api/preview/v2');
  assert.deepEqual(f.calls[0].body, { model: 'm1' });
});

test('MCP tools/list and tools/call are JSON-RPC 2.0 with rising ids', async () => {
  const f = mockFetch((u, init) => {
    const b = JSON.parse(init.body);
    return { json: { jsonrpc: '2.0', id: b.id, result: b.method === 'tools/list' ? { tools: [{ name: 't' }] } : { content: [] } } };
  });
  const c = new VeltaClient({ fetch: f, apiKey: 'k' });
  assert.equal((await c.tools.list()).tools[0].name, 't');
  await c.tools.call('t', { a: 1 });
  assert.equal(f.calls[0].url, DEFAULT_BASE_URL + '/api/mcp');
  assert.deepEqual(f.calls.map((x) => x.body.id), [1, 2]);
  assert.deepEqual(f.calls[1].body.params, { name: 't', arguments: { a: 1 } });
  assert.match(f.calls[0].init.headers.Accept, /text\/event-stream/);
});

test('MCP SSE reply and JSON-RPC error are handled', async () => {
  const sse = mockFetch(() => ({ contentType: 'text/event-stream',
    text: 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n\n' }));
  assert.deepEqual((await new VeltaClient({ fetch: sse }).mcpToolsList()).tools, []);
  const bad = mockFetch(() => ({ json: { jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'no such tool' } } }));
  await assert.rejects(new VeltaClient({ fetch: bad }).mcpToolCall('nope'),
    (e) => e instanceof VeltaError && e.code === -32601);
});

test('custom baseUrl, trailing slash trimmed; network error wrapped', async () => {
  const f = mockFetch(() => ({ json: {} }));
  await new VeltaClient({ fetch: f, baseUrl: 'http://localhost:3000/' }).status();
  assert.equal(f.calls[0].url, 'http://localhost:3000/api/status');
  const boom = new VeltaClient({ fetch: async () => { throw new Error('down'); } });
  await assert.rejects(boom.status(), (e) => e.code === 'network_error');
});

test('defaults are the actual read-only server paths', async () => {
  assert.equal(DEFAULT_ENDPOINTS.catalog, '/api/models/catalog');
  assert.equal(DEFAULT_ENDPOINTS.routePreview, '/api/route/preview');
  assert.equal(DEFAULT_ENDPOINTS.mcp, '/api/mcp');
  const f = mockFetch(() => ({ json: { ok: true } }));
  const c = new VeltaClient({ fetch: f });
  await c.catalog({ sort: 'prompt_price', limit: 5 });
  await c.routePreview({ prompt: 'hi' });
  assert.equal(f.calls[0].url, DEFAULT_BASE_URL + '/api/models/catalog?sort=prompt_price&limit=5');
  assert.equal(f.calls[1].url, DEFAULT_BASE_URL + '/api/route/preview');
});

test('BYOK: key only on byokChat, never on read-only/MCP/route preview', async () => {
  const f = mockFetch((url) => url.includes('/api/mcp')
    ? { json: { jsonrpc: '2.0', id: 1, result: { tools: [] } } }
    : { json: { choices: [{ message: { content: 'byok hi' } }], data: [] } });
  const c = new VeltaClient({ fetch: f, openRouterKey: 'sk-or-test', apiKey: 'beta' });
  assert.equal(await c.byokChatText('yo'), 'byok hi');
  assert.equal(f.calls[0].url, DEFAULT_BASE_URL + '/api/byok/v1/chat/completions');
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer sk-or-test');
  await c.byokModels(); await c.routePreview({ prompt: 'x' }); await c.tools.list();
  await c.restToolsList(); await c.restToolCall('velta_route_preview', { prompt: 'x' });
  await c.mcpInitialize();
  for (const call of f.calls.slice(1)) assert.equal(call.init.headers.Authorization, undefined, call.url);
  assert.equal(f.calls[4].url, DEFAULT_BASE_URL + '/api/tools');
  assert.equal(f.calls[5].url, DEFAULT_BASE_URL + '/api/tools/velta_route_preview');
  assert.equal(f.calls[6].body.method, 'initialize');
  assert.throws(() => new VeltaClient({ fetch: f }).byokChat({ messages: [{ role: 'user', content: 'x' }] }),
    (e) => e.code === 'missing_openrouter_key');
});

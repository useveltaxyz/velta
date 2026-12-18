import test from 'node:test';
import assert from 'node:assert/strict';
import { createVeltaPlugin } from '../src/index.js';
import { VeltaClient } from '../../sdk/src/index.js';

function fakeClient() {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    const json = url.endsWith('/api/status') ? { private_beta: true }
      : url.endsWith('/api/v1/models') ? { data: [{ id: 'm1' }, { id: 'm2' }] }
      : url.endsWith('/api/mcp') ? { jsonrpc: '2.0', id: 1, result: { ok: true } }
      : { choices: [{ message: { content: 'velta says hi' } }] };
    return { ok: true, status: 200, headers: { get: () => 'application/json' },
      text: async () => JSON.stringify(json) };
  };
  return { client: new VeltaClient({ fetch: fetchFn, apiKey: 'vk_live_test' }), calls };
}
const action = (p, n) => p.actions.find((a) => a.name === n);

test('plugin shape: name, description, actions, providers', () => {
  const p = createVeltaPlugin(fakeClient());
  assert.equal(p.name, 'velta');
  assert.deepEqual(p.actions.map((a) => a.name),
    ['VELTA_STATUS', 'VELTA_MODELS', 'VELTA_CHAT', 'VELTA_TOOL_CALL']);
  for (const a of p.actions) { assert.equal(typeof a.validate, 'function'); assert.equal(typeof a.handler, 'function'); }
  assert.equal(typeof p.providers[0].get, 'function');
});

test('actions really call the SDK and report through callback', async () => {
  const { client, calls } = fakeClient();
  const p = createVeltaPlugin({ client });
  const seen = [];
  const cb = async (c) => seen.push(c);
  assert.match((await action(p, 'VELTA_MODELS').handler(null, {}, null, {}, cb)).text, /m1, m2/);
  const chat = await action(p, 'VELTA_CHAT').handler(null, { content: { text: 'hello' } }, null, { parameters: { model: 'm1' } }, cb);
  assert.equal(chat.text, 'velta says hi');
  assert.match((await action(p, 'VELTA_TOOL_CALL').handler(null, {}, null, { parameters: { tool: 't', arguments_json: '{"a":1}' } }, cb)).text, /"ok":true/);
  assert.deepEqual(calls.map((c) => new URL(c.url).pathname),
    ['/api/v1/models', '/api/v1/chat/completions', '/api/mcp']);
  assert.equal(seen.length, 3);
});

test('VELTA_CHAT validate needs a key; provider is empty when down', async () => {
  const noKey = createVeltaPlugin({ client: new VeltaClient({ fetch: async () => { throw new Error('down'); } }) });
  delete process.env.VELTA_API_KEY;
  assert.equal(await action(noKey, 'VELTA_CHAT').validate(null), false);
  process.env.VELTA_API_KEY = 'vk_live_env';
  assert.equal(await action(noKey, 'VELTA_CHAT').validate(null), true);
  delete process.env.VELTA_API_KEY;
  assert.equal((await noKey.providers[0].get(null)).text, '');
  const failed = await action(noKey, 'VELTA_STATUS').handler(null, {}, null, {}, null);
  assert.equal(failed.success, false);
});

test('Velta key goes only to chat; read-only calls carry no Authorization', async () => {
  const { client, calls } = fakeClient();
  const p = createVeltaPlugin({ client });
  await action(p, 'VELTA_STATUS').handler(null, {}, null, {}, null);
  await action(p, 'VELTA_CHAT').handler(null, { content: { text: 'hi' } }, null, {}, null);
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer vk_live_test');
  assert.ok(action(p, 'VELTA_TOOL_CALL').parameters.every((x) => x.schema.type === 'string'));
});

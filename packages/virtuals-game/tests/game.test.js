import test from 'node:test';
import assert from 'node:assert/strict';
import { createVeltaGameFunctions, createVeltaGameWorker } from '../src/index.js';
import { VeltaClient } from '../../sdk/src/index.js';

// Fakes mirroring the documented GAME classes — NOT the real SDK.
class GameFunction { constructor(d) { Object.assign(this, d); } }
class GameWorker { constructor(d) { Object.assign(this, d); } }
class ExecutableGameFunctionResponse { constructor(status, feedback) { this.status = status; this.feedback = feedback; } }
const ExecutableGameFunctionStatus = { Done: 'done', Failed: 'failed' };
const game = { GameFunction, GameWorker, ExecutableGameFunctionResponse, ExecutableGameFunctionStatus };

function fakeClient(key = 'vk_live_test') {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    const json = url.endsWith('/api/status') ? { private_beta: true }
      : url.endsWith('/api/v1/models') ? { data: [{ id: 'm1' }] }
      : url.endsWith('/api/mcp') ? { jsonrpc: '2.0', id: 1, result: { ok: true } }
      : { choices: [{ message: { content: 'velta says hi' } }] };
    return { ok: true, status: 200, headers: { get: () => 'application/json' },
      text: async () => JSON.stringify(json) };
  };
  return { client: new VeltaClient({ fetch: fetchFn, apiKey: key }), calls };
}

test('plain descriptors without GAME classes injected', async () => {
  const fns = createVeltaGameFunctions(fakeClient());
  assert.deepEqual(fns.map((f) => f.name), ['velta_status', 'velta_models', 'velta_chat', 'velta_tool_call']);
  assert.deepEqual(fns[2].args.map((a) => a.name), ['prompt', 'model']);
  assert.equal((await fns[0].executable({})).status, 'done');
});

test('worker + functions built from injected GAME classes, calling the SDK', async () => {
  const { client, calls } = fakeClient();
  const w = createVeltaGameWorker({ ...game, client });
  assert.ok(w instanceof GameWorker);
  assert.ok(w.functions.every((f) => f instanceof GameFunction));
  const chat = w.functions.find((f) => f.name === 'velta_chat');
  const out = await chat.executable({ prompt: 'hello', model: 'm1' }, () => {});
  assert.ok(out instanceof ExecutableGameFunctionResponse);
  assert.equal(out.feedback, 'velta says hi');
  const tool = w.functions.find((f) => f.name === 'velta_tool_call');
  assert.match((await tool.executable({ tool: 't', arguments_json: '{"a":1}' })).feedback, /"ok":true/);
  assert.equal(JSON.parse(calls[1].init.body).params.arguments.a, 1);
  assert.equal((await w.getEnvironment()).velta_status.private_beta, true);
});

test('failures come back as Failed feedback, not throws', async () => {
  const fns = createVeltaGameFunctions({ ...game, ...fakeClient(null) });
  const out = await fns.find((f) => f.name === 'velta_chat').executable({ prompt: 'x' });
  assert.equal(out.status, 'failed');
  assert.match(out.feedback, /missing_api_key/);
  assert.equal((await fns.find((f) => f.name === 'velta_chat').executable({})).status, 'failed');
});

test('VELTA_API_KEY env supplies the chat key when no apiKey option is given', async () => {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    return { ok: true, status: 200, headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: 'env hi' } }] }) };
  };
  process.env.VELTA_API_KEY = 'vk_live_env';
  try {
    const fns = createVeltaGameFunctions({ fetch: fetchFn });
    const out = await fns.find((f) => f.name === 'velta_chat').executable({ prompt: 'x' });
    assert.equal(out.feedback, 'env hi');
    assert.equal(new URL(calls[0].url).pathname, '/api/v1/chat/completions');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer vk_live_env');
  } finally { delete process.env.VELTA_API_KEY; }
});

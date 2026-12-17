// Live, read-only smoke test against production. No account, no real key,
// no spend: the only chat call uses a deliberately malformed key and must be
// rejected by Velta itself before anything reaches OpenRouter.
//   node packages/live-smoke.mjs
import assert from 'node:assert/strict';
import { VeltaClient } from './sdk/src/index.js';
import { createVeltaPlugin } from './elizaos-plugin/src/index.js';
import { createVeltaGameFunctions } from './virtuals-game/src/index.js';

const c = new VeltaClient();
const log = (k, v) => console.log(k, JSON.stringify(v));

const st = await c.status(); log('status', st);
assert.equal(st.byokEnabled, true);
const init = await c.mcpInitialize(); log('mcp initialize', init.serverInfo);
assert.equal(init.serverInfo.name, 'velta-read-only');
const tools = (await c.tools.list()).tools; log('mcp tools', tools.map((t) => t.name));
assert.equal(tools.length, 22);
const preview = await c.tools.call('velta_route_preview', { prompt: 'Summarise this paragraph', mode: 'cheap' });
log('mcp velta_route_preview isError', preview.isError ?? false);
assert.ok(!preview.isError && preview.content?.length);
const rest = await c.restToolCall('velta_chain_status', { chain: 'robinhood' });
log('rest velta_chain_status', rest.result ?? rest);
const cat = await c.catalog({ limit: 3 }); log('catalog', { total: cat.total, catalog_models: cat.catalog_models });
const bm = await c.byokModels(); log('byok models', bm.data.length);
assert.ok(bm.data.some((m) => m.id === 'velta/auto'));

// Malformed key: rejected by Velta, never forwarded, nothing spent.
try {
  await c.byokChat({ messages: [{ role: 'user', content: 'hi' }] }, { openRouterKey: 'not-a-real-key' });
  assert.fail('malformed key was accepted');
} catch (e) { log('byok malformed key', { status: e.status, code: e.code }); assert.equal(e.status, 401); }

const p = createVeltaPlugin();
const a = (n) => p.actions.find((x) => x.name === n);
log('eliza VELTA_MODELS', (await a('VELTA_MODELS').handler(null, {}, null, {}, null)).text);
const toolOut = await a('VELTA_TOOL_CALL').handler(null, {}, null,
  { parameters: { tool: 'velta_route_preview', arguments_json: '{"prompt":"hello","mode":"cheap"}' } }, null);
log('eliza VELTA_TOOL_CALL success', toolOut.success); assert.equal(toolOut.success, true);

const fns = createVeltaGameFunctions();
log('game velta_status', (await fns[0].executable({})).status);
log('game velta_chat no key', await fns[2].executable({ prompt: 'hi' }));
console.log('LIVE SMOKE OK');

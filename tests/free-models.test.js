import test from 'node:test';
import assert from 'node:assert/strict';
import { meteredCompletion } from '../lib/metered.js';
import { configStatus, freeTiers, reservationMicro, sanitizeFreeCatalog } from '../lib/policy.js';

const raw = [
  { id: 'z-ai/glm-5.3:free', name: 'GLM free', context_length: 1000000, pricing: { prompt: '0', completion: '0' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
  { id: 'paid/model:free', pricing: { prompt: '0.000001', completion: '0' } },
  { id: 'paid/model', pricing: { prompt: '0', completion: '0' } },
  { id: 'img/model:free', pricing: { prompt: '0', completion: '0' }, architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
];

test('free-only is default and only verified $0 :free text models pass', () => {
  assert.equal(configStatus({}).freeModelsOnly, true);
  // Paid routing needs BOTH flags: routing intent alone never spends.
  assert.equal(configStatus({ VELTA_PAID_MODELS: '1' }).freeModelsOnly, true);
  assert.equal(configStatus({ VELTA_UPSTREAM_FUNDED: '1' }).freeModelsOnly, true);
  assert.equal(configStatus({ VELTA_PAID_MODELS: '1', VELTA_UPSTREAM_FUNDED: '1' }).freeModelsOnly, false);
  const c = sanitizeFreeCatalog(raw);
  assert.deepEqual(c.map((m) => m.id), ['z-ai/glm-5.3:free']);
  assert.equal(reservationMicro({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 100, models: [c[0].id], catalog: c }), 0);
});

test('free call with $0 balance records $0, no fee, shared limits checked', async () => {
  const catalog = sanitizeFreeCatalog(raw), buckets = [], settled = [];
  let reserved;
  const store = {
    rateLimit: async (bucket, limit, seconds) => { buckets.push([bucket, limit, seconds]); return { allowed: true, retryAfter: 60 }; },
    loopCount: async () => 0,
    reserve: async (a) => { reserved = a; return { ok: true }; },
    refund: async () => true,
    settle: async (a) => { settled.push(a); return true; },
  };
  let seq = 0;
  const r = await meteredCompletion({
    user: { id: 'u1' }, key: { id: 'k1', name: 'k', agent_id: null },
    body: { model: 'velta/auto', messages: [{ role: 'user', content: 'hi' }], max_tokens: 16 },
    store, catalog, allowed: catalog.map((m) => m.id), tiers: freeTiers(catalog),
    makeId: (p) => p + (++seq),
    limits: { keyPerMinute: 20, userPerMinute: 60, loopLimit: 20, maxRequestMicro: 250000,
      global: [['free:minute', 20, 60], ['free:day', 50, 86400]] },
    fetchUpstream: async (p) => {
      assert.equal(p.model, 'z-ai/glm-5.3:free');
      assert.equal(p.provider.data_collection, 'deny');
      return { ok: true, status: 200, data: { model: p.model, choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0 } } };
    },
  });
  assert.equal(reserved.amount, 0);
  assert.equal(settled[0].cost, 0);
  assert.equal(r.data.velta.cost_usd, 0);
  assert.equal(r.data.velta.free_model, true);
  assert.ok(buckets.some((b) => b[0] === 'free:day' && b[1] === 50));
});

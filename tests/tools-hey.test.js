import test from 'node:test';
import assert from 'node:assert/strict';
import { heyBuilder, HEY_NOTE, shapeHeyCard } from '../lib/tools-hey.js';
import { callTool, toolByName } from '../lib/tools.js';

const ADDR = '0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504';
const CARD = {
  contract_address: ADDR.toLowerCase(), chain_id: 4663,
  hey_project_name: 'Velta', hey_project_url: 'https://heyresearch.xyz/project/velta',
  project_link: 'https://heyresearch.xyz/project/velta?utm_source=partner',
  token_verification: 'VERIFIED', token_verification_label: 'Project names this contract',
  activity_applies_to_token: true,
  hey_status: 'SHIPPING', hey_status_label: 'Shipping', hey_status_help: 'Shipped something meaningful in the last 7 days.',
  research_level: 'VERIFIED_BUILDER', verified_builder: true, shows_verified_builder: true,
  meaningful_ships_30d: 2,
  latest_meaningful_ship: { title: 'v0.3.0', url: 'https://github.com/useveltaxyz/velta/releases/tag/v0.3.0', timestamp: '2026-12-18T15:41:00Z', kind: 'release', evidence_id: 'ship:1', evidence_link: 'https://heyresearch.xyz/evidence/ship:1' },
  market_status: 'context', as_of: '2026-12-18T16:00:00Z', disclaimer: 'HEY reports what a team shipped, not a rating or verdict.',
};

const reply = (status, json) => async (url, init) => {
  reply.last = { url, init };
  return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
};

test('hey: calls the Partner Card with the integration header, key only from env', async () => {
  let fetchFn = reply(200, CARD);
  await heyBuilder({ address: ADDR }, { fetchFn, noCache: true, env: {} });
  assert.equal(reply.last.url, `https://heyresearch.xyz/api/v1/builder?chain=4663&token=${ADDR.toLowerCase()}`);
  assert.equal(reply.last.init.headers['x-hey-integration'], 'velta/0.3.0');
  assert.equal(reply.last.init.headers.authorization, undefined);
  fetchFn = reply(200, CARD);
  await heyBuilder({ address: ADDR }, { fetchFn, noCache: true, env: { HEY_API_KEY: 'hey_test' } });
  assert.equal(reply.last.init.headers.authorization, 'Bearer hey_test');
});

test('hey: passes HEY wording through, always links, never a verdict', async () => {
  const out = await heyBuilder({ address: ADDR }, { fetchFn: reply(200, CARD), noCache: true, env: {} });
  assert.equal(out.found, true);
  assert.equal(out.project_link, CARD.project_link);
  assert.equal(out.hey_status_label, 'Shipping');
  assert.equal(out.token_verification_label, 'Project names this contract');
  assert.equal(out.meaningful_ships_30d, 2);
  assert.equal(out.verified_builder, true);
  assert.equal(out.note, HEY_NOTE);
  assert.equal(out.market_status, undefined); // market context is not passed through
  const text = JSON.stringify(out).replace(HEY_NOTE, '');
  assert.doesNotMatch(text, /\b(safe|unsafe|risky|scam|rug|score|grade|abandoned|dead)\b/i);
});

test('hey: a null count stays null and is marked not measured', () => {
  const out = shapeHeyCard({ ...CARD, meaningful_ships_30d: null });
  assert.equal(out.meaningful_ships_30d, null);
  assert.equal(out.meaningful_ships_30d_note, 'not measured');
});

test('hey: a mismatched token gets no project or activity attached', () => {
  const out = shapeHeyCard({ ...CARD, token_verification: 'MISMATCH', activity_applies_to_token: false });
  assert.equal(out.activity_applies_to_token, false);
  for (const k of ['hey_project_name', 'project_link', 'hey_status_label', 'meaningful_ships_30d', 'latest_meaningful_ship', 'verified_builder']) {
    assert.equal(out[k], undefined, k);
  }
  assert.match(out.note, /does not match/);
});

test('hey: 404 says only "not published", errors show nothing', async () => {
  const nf = await heyBuilder({ address: ADDR }, { fetchFn: reply(404, { error: 'not_found', scan_url: 'https://heyresearch.xyz/scan?x' }), noCache: true, env: {} });
  assert.equal(nf.found, false);
  assert.match(nf.note, /has not published a project/);
  assert.equal(nf.hey_status_label, undefined);
  await assert.rejects(heyBuilder({ address: ADDR }, { fetchFn: reply(429, {}), noCache: true, env: {} }), { code: 'upstream_rate_limited' });
  await assert.rejects(heyBuilder({ address: ADDR }, { fetchFn: reply(503, {}), noCache: true, env: {} }), { code: 'upstream_unavailable' });
  await assert.rejects(heyBuilder({ address: ADDR }, { fetchFn: async () => { throw new Error('down'); }, noCache: true, env: {} }), { code: 'upstream_unavailable' });
  await assert.rejects(heyBuilder({ address: 'nope' }, { fetchFn: reply(200, CARD), env: {} }), { code: 'invalid_request' });
  await assert.rejects(heyBuilder({ address: ADDR, extra: 1 }, { fetchFn: reply(200, CARD), env: {} }), { code: 'invalid_request' });
});

test('hey: answers are cached for at most a minute', async () => {
  let calls = 0;
  const fetchFn = async () => { calls++; return new Response(JSON.stringify(CARD), { status: 200 }); };
  const addr = '0x' + '1'.repeat(40);
  await heyBuilder({ address: addr }, { fetchFn, env: {}, now: 1_000_000 });
  await heyBuilder({ address: addr }, { fetchFn, env: {}, now: 1_059_000 });
  assert.equal(calls, 1);
  await heyBuilder({ address: addr }, { fetchFn, env: {}, now: 1_061_000 });
  assert.equal(calls, 2);
});

test('hey: registered as a read-only tool and callable through the registry', async () => {
  const t = toolByName('velta_hey_builder');
  assert.ok(t);
  assert.equal(t.inputSchema.additionalProperties, false);
  assert.match(t.description, /Not a safety rating/);
  const out = await callTool('velta_hey_builder', { address: ADDR }, { fetchFn: reply(200, CARD), noCache: true, env: {} });
  assert.equal(out.source, 'HEY Research Lab');
});

test('hey: /tools panel follows HEY rules of use', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../app/tools/page.jsx', import.meta.url), 'utf8');
  const card = page.slice(page.indexOf('function HeyCard'), page.indexOf('function Panel'));
  assert.match(card, /value\.project_link/); // always links HEY
  assert.match(card, /'Not measured'/); // null count is never shown as zero
  assert.match(card, /activity_applies_to_token === false/); // no project on a mismatch
  assert.match(card, /value\.note/); // the not-a-verdict note is shown
  assert.doesNotMatch(card, /\b(safe|unsafe|risky|scam|rug|score|grade)\b/i);
  assert.match(page, /runTool\('hey', 'velta_hey_builder'/);
});

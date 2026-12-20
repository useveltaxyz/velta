import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CHECKS, buildStatusPayload, componentStates, runCheck, runChecks } from '../app/status/status-logic.js';
import { configStatus } from '../lib/policy.js';

// Copy is hard-wrapped in the source; assertions are about words, not columns.
const read = async (p) => (await readFile(new URL(`../${p}`, import.meta.url), 'utf8')).replace(/\s+/g, ' ');
const PAGES = {
  status: await read('app/status/page.jsx'),
  statusClient: await read('app/status/status-client.jsx'),
  shell: await read('app/status/shell.jsx'),
  support: await read('app/support/page.jsx'),
  terms: await read('app/terms/page.jsx'),
  privacy: await read('app/privacy/page.jsx'),
  security: await read('app/security/page.jsx'),
  route: await read('app/api/status/route.js'),
};
const ALL = Object.values(PAGES).join('\n');

const reply = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => { if (body === undefined) throw new Error('not json'); return body; },
});

const GOOD = {
  '/api/status': buildStatusPayload(configStatus({})),
  '/api/models/catalog?limit=1': { catalog_models: 447, stale: false, data: [{ id: 'a/b' }] },
  '/api/v1/models': { catalog_stale: false, data: [{ id: 'velta/auto' }, { id: 'a/b' }] },
  '/api/route/preview': { pick: { id: 'a/b' }, stored: false, catalog_stale: false },
  '/api/tools': { tools: Array.from({ length: 8 }, (_, i) => ({ name: `t${i}` })) },
  '/api/mcp': { jsonrpc: '2.0', id: 1, result: { tools: Array.from({ length: 8 }, (_, i) => ({ name: `t${i}` })) } },
  '/api/docs': { endpoints: [{ path: '/api/status' }] },
};

test('every shell page exists, uses the shared shell, and is English public copy', () => {
  for (const [name, src] of Object.entries(PAGES)) assert.ok(src.length > 400, name);
  for (const name of ['status', 'support', 'terms', 'privacy', 'security']) {
    assert.match(PAGES[name], /<Shell current="\//, name);
    assert.match(PAGES[name], /export const metadata/, name);
    assert.doesNotMatch(PAGES[name], /\b(belum|sudah|kamu|jangan|halaman|kontak)\b/i, name);
  }
  // Header nav stays; the footer link block was removed at the operator's order.
  assert.match(PAGES.shell, /SiteNav/);
  assert.doesNotMatch(PAGES.shell, /sh-foot|There is no token/);
});

test('no invented contact, entity, jurisdiction, audit, uptime or social account', () => {
  assert.doesNotMatch(ALL, /mailto:|[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
  assert.doesNotMatch(ALL, /twitter\.com|discord|telegram|t\.me/i);
  assert.match(ALL, /github\.com\/useveltaxyz\/velta/);
  assert.match(ALL, /x\.com\/usevelta/);
  assert.doesNotMatch(ALL, /\b(Inc\.|Ltd\.?|LLC|GmbH|Pte|PT\.? [A-Z])\b/);
  assert.doesNotMatch(ALL, /governed by the laws|jurisdiction of|courts of/i);
  assert.doesNotMatch(ALL, /99\.\d+\s*%|uptime of|SLA of|SOC ?2|ISO ?27001|audited by|penetration tested by/i);
  assert.doesNotMatch(ALL.replace(/https:\/\/(github\.com\/useveltaxyz\/velta|x\.com\/usevelta)/g,''), /https?:\/\/(?!<this-host>)/i);
  assert.doesNotMatch(PAGES.support, /no support contact yet/i);
  assert.match(PAGES.security, /No audit, and no reporting channel yet/);
  assert.match(PAGES.status, /no uptime percentage/i);
});

test('nothing that is not live is described as live', () => {
  assert.doesNotMatch(ALL, /\b(vault|vCREDIT|payments|deposits|balance|accounts|on-chain records?)\b[^.]{0,40}\b(is|are) (now )?live\b/i);
  assert.doesNotMatch(ALL, /sign up (now|today)|create (your|an) account|top up your Velta|deposit (now|USDC)|buy vCREDIT|earn yield/i);
  for (const name of ['support', 'terms', 'privacy', 'security']) {
    assert.match(PAGES[name], /vCREDIT|token/i, name);
    assert.match(PAGES[name], /OpenRouter/, name);
  }
  assert.match(PAGES.terms, /no\s+token issued by Velta/);
  assert.match(PAGES.terms, /not been externally audited/);
});

test('terms and privacy are final published documents', () => {
  for (const name of ['terms', 'privacy']) {
    assert.doesNotMatch(PAGES[name], /draft/i, name);
    assert.match(PAGES[name], /Effective December 17, 2026/, name);
    assert.match(PAGES[name], /operated by Velta/, name);
  }
  for (const phrase of [
    /Rate-limit/, /Vercel/, /Google Fonts/, /DexScreener/,
    /never asks for a seed phrase/, /Your rights and controls/, /Cookies/, /Retention/,
  ]) assert.match(PAGES.privacy, phrase);
  assert.match(PAGES.terms, /Your Velta key is shown once/); assert.doesNotMatch(PAGES.terms+PAGES.privacy, /byok/i);
  assert.match(PAGES.terms, /no cash value/);
  assert.match(PAGES.terms, /Withdrawals stay open/);
  assert.match(PAGES.terms, /no fee/i);
});

test('/api/status keeps every old field and only adds booleans', () => {
  const config = configStatus({ VELTA_KILL_SWITCH: '1' });
  const payload = buildStatusPayload(config);
  for (const [k, v] of Object.entries(config)) assert.equal(payload[k], v, k);
  assert.deepEqual(Object.keys(payload).sort(), [...Object.keys(config), 'features'].sort());
  assert.ok(Object.values(payload.features).every((v) => typeof v === 'boolean'));
  assert.deepEqual(payload.features, {
    byok_chat_and_api: false,
    read_only_tools_and_mcp: true,
    accounts: false,
    custodial_completions: false,
    velta_money_balance_and_payments: false,
    vault: true,
    vault_deployed: true,
    vault_topups_open: false,
    vault_billing: false,
    x402: false,
    vcredit: false,
    onchain_records: false,
    streaming: false,
    web_search: false,
    holder_tier: false,
    paid_models: false,
    tool_directory: false,
  });
  // Vault contract is deployed; that still does not open payments or top-ups.
  const full = buildStatusPayload(configStatus({
    DATABASE_URL: 'x', SESSION_SECRET: 'x', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x',
    OPENROUTER_API_KEY: 'x', VELTA_OPERATOR_EMAILS: 'x', APP_URL: 'x',
  }));
  assert.equal(full.features.accounts, true);
  assert.equal(full.features.vault, true);
  assert.equal(full.features.vault_topups_open, false);
  assert.equal(full.features.vault_billing, false);
  assert.equal(full.features.x402, false);
  assert.equal(full.features.vcredit, false);
  assert.equal(full.features.onchain_records, false);
  assert.equal(full.features.velta_money_balance_and_payments, false);
  // Billing/x402 flags derive from config: fully env-configured still
  // reports disabled while no signer/settlement is wired, and configured
  // is reported separately so the two states are never conflated.
  const configured = configStatus({
    VELTA_VAULT_ENABLED: '1', VELTA_X402_ENABLED: '1',
    VELTA_VAULT_ADDRESS: '0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248',
    VELTA_OPERATOR_KEY: 'present-only-never-echoed',
    VELTA_X402_DOMAIN_NAME: 'Global Dollar', VELTA_X402_DOMAIN_VERSION: '1',
  });
  assert.equal(configured.vaultBillingConfigured, true);
  assert.equal(configured.x402Configured, true);
  assert.equal(configured.billingEnabled, false);
  assert.equal(configured.x402Enabled, false);
  const configuredPayload = buildStatusPayload(configured);
  assert.equal(configuredPayload.features.vault_billing, false);
  assert.equal(configuredPayload.features.x402, false);
  assert.ok(!JSON.stringify(configuredPayload).includes('present-only-never-echoed'));
  assert.match(PAGES.route, /buildStatusPayload\(status\(\)\)/);
});

test('the status page calls the real endpoints and never a model', async () => {
  const seen = [];
  const results = await runChecks({
    fetchFn: async (path, init) => { seen.push([path, init]); return reply(200, GOOD[path]); },
  });
  assert.deepEqual(results.map((r) => r.id), ['status', 'catalog', 'models', 'route-preview', 'tools', 'mcp', 'docs']);
  assert.ok(results.every((r) => r.state === 'responding' && r.http === 200));
  assert.match(results[1].detail, /447 models/);
  assert.match(results[5].detail, /8 tools/);
  for (const [path, init] of seen) {
    assert.doesNotMatch(path, /chat\/completions/, 'a status check must not spend a key');
    assert.ok(path.startsWith('/api/'), path);
    assert.doesNotMatch(JSON.stringify(init?.headers || {}), /authorization/i);
    assert.equal(init.cache, 'no-store');
  }
  assert.equal(CHECKS.length, 7);
});

test('failures are reported as they are: 429 unknown, stale degraded, 500 and silence down', async () => {
  const byId = Object.fromEntries(CHECKS.map((c) => [c.id, c]));
  const limited = await runCheck(byId.catalog, { fetchFn: async () => reply(429, { error: {} }) });
  assert.equal(limited.state, 'unknown');
  assert.match(limited.detail, /proves nothing/);

  const stale = await runCheck(byId.catalog, {
    fetchFn: async () => reply(200, { catalog_models: 447, stale: true, data: [] }),
  });
  assert.equal(stale.state, 'degraded');
  assert.match(stale.detail, /stale/);

  const staleModels = await runCheck(byId['models'], {
    fetchFn: async () => reply(200, { catalog_stale: true, data: [{ id: 'velta/auto' }] }),
  });
  assert.equal(staleModels.state, 'degraded');

  const broken = await runCheck(byId.mcp, { fetchFn: async () => reply(503, { error: {} }) });
  assert.equal(broken.state, 'down');
  assert.match(broken.detail, /HTTP 503/);

  const silent = await runCheck(byId.tools, { fetchFn: async () => { throw new Error('offline'); } });
  assert.equal(silent.state, 'down');
  assert.equal(silent.http, null);

  // A 200 that says nothing is not green.
  for (const body of [{}, { tools: [] }, undefined, { tools: 'eight' }]) {
    const hollow = await runCheck(byId.tools, { fetchFn: async () => reply(200, body) });
    assert.equal(hollow.state, 'degraded', JSON.stringify(body));
  }
  const noAuto = await runCheck(byId['models'], { fetchFn: async () => reply(200, { data: [{ id: 'a/b' }] }) });
  assert.equal(noAuto.state, 'degraded');
  const stored = await runCheck(byId['route-preview'], { fetchFn: async () => reply(200, { pick: { id: 'a/b' }, stored: true }) });
  assert.equal(stored.state, 'degraded');
});

test('components come from the server answer, and silence means unknown', () => {
  const rows = componentStates(buildStatusPayload(configStatus({})));
  const state = Object.fromEntries(rows.map((r) => [r.id, r.state]));
  assert.deepEqual(state, {
    accounts: 'not_live', custodial: 'not_live', payments: 'not_live',
    vault: 'enabled', vcredit: 'not_live', onchain: 'not_live', streaming: 'not_live', search: 'not_live',
    holder: 'not_live', paid: 'not_live', directory: 'not_live',
  });
  // Enabled is the ceiling here: none of these was called, so none is "responding".
  assert.ok(rows.every((r) => r.state !== 'responding'));
  assert.match(rows.find((r) => r.id === 'vcredit').detail, /did not issue it/);

  for (const missing of [null, undefined, {}, { paymentsEnabled: true }, 'nope']) {
    assert.ok(componentStates(missing).every((r) => r.state === 'unknown'), JSON.stringify(missing));
  }
  // A partial payload does not get the rest filled in from memory.
  const partial = componentStates({ features: { vault: true } });
  assert.equal(partial.find((r) => r.id === 'vault').state, 'enabled');
  assert.ok(partial.filter((r) => r.id !== 'vault').every((r) => r.state === 'unknown'));
});

test('status web_search/topups sync with server config, detail follows flag', () => {
  // Default env: search off, top-ups closed, detail says so.
  const off = buildStatusPayload(configStatus({}));
  assert.equal(off.webSearchEnabled, false);
  assert.equal(off.features.web_search, false);
  assert.equal(off.features.vault_topups_open, false);
  const offRows = componentStates(off);
  assert.equal(offRows.find((r) => r.id === 'search').state, 'not_live');
  assert.match(offRows.find((r) => r.id === 'search').detail, /503 search_disabled/);
  // Flag + configured provider: features and detail flip together (no
  // hardcoded false left behind). This env is never set in production.
  const on = buildStatusPayload(configStatus({ VELTA_WEB_SEARCH: '1' }));
  assert.equal(on.webSearchEnabled, true);
  assert.equal(on.features.web_search, true);
  assert.equal(on.features.vault_topups_open, false);
  const onRows = componentStates(on);
  assert.equal(onRows.find((r) => r.id === 'search').state, 'enabled');
  assert.match(onRows.find((r) => r.id === 'search').detail, /POST \/api\/search via ddg-lite/);
  // Keyed provider without its key stays off everywhere.
  const noKey = buildStatusPayload(configStatus({
    VELTA_WEB_SEARCH: '1', VELTA_WEB_SEARCH_PROVIDER: 'tavily',
  }));
  assert.equal(noKey.features.web_search, false);
});

test('status: paid row describes the sponsored pool from the server answer', async () => {
  const { buildStatusPayload } = await import('../app/status/status-logic.js');
  const fn = (await import('../app/status/status-logic.js')).componentStates;
  const payload = buildStatusPayload({ paidModelsEnabled: true, sponsoredPoolUsdPerDay: 2 });
  assert.equal(payload.features.paid_models, true);
  assert.ok(Object.values(payload.features).every((v) => typeof v === 'boolean'));
  if (typeof fn === 'function') {
    const row = fn(payload).find((r) => r.id === 'paid');
    assert.equal(row.state, 'enabled');
    assert.match(row.detail, /\$2 of model cost per UTC day/);
    assert.match(row.detail, /no cash value/);
  }
});

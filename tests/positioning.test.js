import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { apiDocs } from '../lib/tools-docs.js';
import { componentStates } from '../app/status/status-logic.js';

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');
const landing = await read('public/landing.html');
const shell = await read('app/status/shell.jsx');
const status = await read('app/status/page.jsx');

test('the Velta account is the face of the site, no BYOK', () => {
  assert.match(landing, /<h1[^>]*>The agent economy, <i[^>]*>kept on file\.<\/i><\/h1>/);
  assert.doesNotMatch(landing, /Your key\. <i|Bring your key\. Chat now\./);
  assert.match(landing, /money layer for AI agents: one balance they spend from/);
  assert.match(landing, /agent budgets|Agent budgets/);
  assert.match(landing, /Start building/);
  assert.doesNotMatch(landing, /byok/i);
  assert.match(landing, /family=Sora/); assert.match(landing, /family=Inter/);
  const nav = landing.slice(landing.indexOf('id="links"'), landing.indexOf('id="mb"'));
  assert.doesNotMatch(nav, /byok/i);
  assert.match(nav, /class="btn p" href="\/app">Sign in free</);
  assert.doesNotMatch(shell, /byok/i);
  // Working surfaces are kept, not deleted in the repositioning.
  for (const href of ['/tools', '/plugins', '/docs', '/status', '/vault']) {
    assert.ok(landing.includes(`href="${href}"`), href);
  }
});

test('public free tier and not-live money status are prominent and nothing fake is sold', () => {
  // The operator removed the hero status banner; factual status stays on /status.
  assert.doesNotMatch(landing, /live-status/);
  assert.doesNotMatch(landing, /Live now: anyone can sign in with Google/);
  assert.match(status.replace(/\s+/g, ' '), /free models are live on the public free tier, and paid models run from a daily pool Velta funds whenever the Paid models row below says enabled; top-ups and money balances are not live yet\.<\/b> The Velta vault has been tested end to end on-chain by the operator \(deposit, allowance, charge, settle, withdraw\)\. Public top-up remains closed pending external audit; no money is being accepted and Velta takes no fee/);
  for (const src of [landing, shell, status]) {
    assert.doesNotMatch(src, /top up now|deposit now|sign up now|create your account|buy credits|earn yield/i);
    assert.doesNotMatch(src, /\b(balance|accounts|payments|vault)\b[^.<]{0,30}\b(is|are) (now )?live\b/i);
  }
  // Velta takes no fee, ever: no fee/markup claim anywhere on the landing.
  assert.match(landing, /Velta takes no fee and adds no markup/);
  assert.doesNotMatch(landing, /fee for Velta|earn a fee|8% (fee|over)/i);
});

test('docs and status put the account first and keep money not live', () => {
  const d = apiDocs();
  assert.match(d.summary, /^The main Velta product is one account and balance/);
  assert.match(d.summary, /Public free tier is live for Google login, Velta keys and verified \$0 free models/);
  assert.match(d.summary, /top-ups, money balances and payments are not live, no money is being accepted, and Velta takes no fee/);
  assert.deepEqual(d.endpoints.slice(0, 2).map((e) => e.path),
    ['/api/v1/models', '/api/v1/chat/completions']);
  assert.ok(!d.endpoints.some((e) => /byok/i.test(e.path)));
  assert.ok(d.disabled.some((x) => /top-ups/.test(x.feature) && /no money is being accepted/.test(x.reason)));
  const rows = componentStates(null);
  assert.deepEqual(rows.slice(0, 4).map((r) => r.id),
    ['accounts', 'payments', 'custodial', 'vault']);
});

test('security page states key custody that can be checked on-chain', async () => {
  const { readFile } = await import('node:fs/promises');
  const sec = await readFile(new URL('../app/security/page.jsx', import.meta.url), 'utf8');
  assert.match(sec, /Vault owner: a 2-of-3 Safe/);
  assert.match(sec, /0xf128e7c11ac38a718b5f404803ae0f937824bc4d/);
  for (const a of ['0xfdf16061358fa4b9098de253f2d7e73d08836e60', '0x566c2ab1c6dc69c7d8416101bd8e3670cce98625', '0x4e9ddcf5c40c35292aca2a380d0737d7d3da8f51']) assert.ok(sec.includes(a), a);
  // The hot keys are named as single keys, never folded into the multisig claim.
  // Who holds the signers is said plainly, so 2-of-3 is not read as independent control.
  assert.match(sec, /the founder, all three/);
  assert.match(sec, /not against one person&apos;s decision/);
  assert.match(sec, /Vault operator: one hot key/);
  assert.match(sec, /Receipt seals: one hot key/);
  assert.doesNotMatch(sec, /all (of our|Velta) keys are (in a )?multisig/i);
});

test('roadmap lists paid models and the holder tier as live, not switched off', async () => {
  const roadmap = await read('app/roadmap/page.jsx');
  const live = roadmap.slice(roadmap.indexOf('const LIVE'), roadmap.indexOf('const NEXT'));
  const next = roadmap.slice(roadmap.indexOf('const NEXT'), roadmap.indexOf('const DESIGN'));
  assert.match(live, /Paid models \(400\+\)/);
  assert.match(live, /up to \$2 of model cost per UTC day/);
  assert.match(live, /\$VELTA holder tier/);
  assert.match(live, /at least 1,000,000 \$VELTA for 24 hours/);
  assert.doesNotMatch(next, /Paid models|holder tier/);
  assert.doesNotMatch(roadmap, /free models today|Opens when the upstream model account is funded/);
  const readme = await read('README.md');
  assert.doesNotMatch(readme, /paid models are\n {2}not live yet/);
});

test('MIT covers the plugins/packages only, not the site or API', async () => {
  const readme = await read('README.md');
  assert.match(readme, /The plugins and packages in `packages\/` are MIT-licensed/);
  assert.match(readme, /The site, the API and the rest of this repository are not MIT-licensed/);
  const plugins = await read('app/plugins/page.jsx');
  assert.match(plugins, /The plugins on this page are MIT-licensed/);
  assert.match(plugins, /not the Velta site or API/);
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.license, undefined);
  await assert.rejects(read('LICENSE'));
});

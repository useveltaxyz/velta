import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');

test('changelog: page exists, newest first, linked from every footer', async () => {
  const page = await read('app/changelog/page.jsx');
  const landing = await read('public/landing.html');
  const layout = await read('app/layout.jsx');
  const versions = [...page.matchAll(/version: '(v[0-9.]+)'/g)].map((m) => m[1]);
  assert.ok(versions.length >= 3);
  assert.equal(versions[0], 'v0.3.1');
  assert.match(page, /releases\/tag\/v0\.3\.0/);
  assert.match(page, /releases\/tag\/v0\.3\.1/);
  assert.match(landing, /href="\/changelog">Changelog<\/a>/);
  assert.match(layout, /href="\/changelog">Changelog<\/a>/);
});

test('changelog: keeps the token apart from the product and sells nothing', async () => {
  const page = await read('app/changelog/page.jsx');
  assert.match(page, /not a balance, not a credit and not a way to pay for calls/);
  assert.doesNotMatch(page, /buy now|price|pump|moon|to the moon|100x|guaranteed/i);
  assert.doesNotMatch(page, /top-ups? (are|is) (now )?live|balance (is|are) (now )?live/i);
});

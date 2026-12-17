import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { TOOLS } from '../lib/tools.js';

const page = await readFile(new URL('../app/tools/page.jsx', import.meta.url), 'utf8');
const landing = await readFile(new URL('../public/landing.html', import.meta.url), 'utf8');

test('tools page wires every live read-only surface', () => {
  // Every registered tool is testable on the page, by panel or by the tester.
  for (const { name } of TOOLS) assert.match(page, new RegExp(name), name);
  assert.match(page, /Try any tool/);
  assert.match(page, /No keyless history source/);
  assert.doesNotMatch(page, /eight tools|Eight read-only/);
  for (const chain of ['robinhood', 'ethereum', 'base', 'arbitrum', 'bnb', 'solana']) {
    assert.match(page, new RegExp(`'${chain}'`));
  }
  assert.match(page, /tools\/list/);
  assert.match(page, /tools\/call/);
  assert.match(page, /initialize/);
  assert.match(page, /claude mcp add --transport http/);
  assert.match(page, /mcpServers/);
});

test('tools page has no wallet, signing, key, or transaction path', () => {
  assert.doesNotMatch(page, /window\.ethereum|eth_send|personal_sign|privateKey|seedPhrase|localStorage/);
  assert.match(page, /Sign nothing/);
  assert.match(landing, /href="\/tools">Tools<\/a>/);
});

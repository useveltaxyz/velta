import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');

test('holder ui: console links a wallet by signing only, through the holder routes', async () => {
  const page = await read('app/app/page.jsx');
  assert.match(page, /function Holder\(/);
  assert.match(page, /<Holder /);
  assert.match(page, /'\/api\/holder\/nonce', 'POST'/);
  assert.match(page, /'\/api\/holder\/link', 'POST'/);
  assert.match(page, /'\/api\/holder', 'DELETE'/);
  assert.match(page, /personal_sign/);
  // Signing only: the console never asks the wallet to send or approve anything.
  assert.doesNotMatch(page, /eth_sendTransaction|eth_signTypedData|wallet_switchEthereumChain|approve\(/);
  assert.match(page, /no transaction, no gas/);
});

test('holder ui: says plainly when the tier is off and keeps the token apart from credits', async () => {
  const page = await read('app/app/page.jsx');
  assert.match(page, /Built and switched off/);
  assert.match(page, /not a balance, not a credit and not a way to pay for calls/);
  assert.doesNotMatch(page, /buy \$VELTA|price|pump|moon|100x|guaranteed/i);
});

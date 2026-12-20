import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECTORY_LIMITS, callCommitment, callListing, directoryConfig, matchesQuery,
  parseEndpoint, parseInputSchema, parseSlug, receiptModel, shapeListing, shapeResult, validateListing,
} from '../lib/directory.js';
import { configStatus } from '../lib/policy.js';

const good = {
  slug: 'weather-now', name: 'Weather now',
  description: 'Current weather for a city, as JSON.',
  endpoint: 'https://api.example.org/weather',
};

test('directory: off unless VELTA_DIRECTORY is on, and status reports it', () => {
  assert.equal(directoryConfig({}).enabled, false);
  assert.equal(directoryConfig({ VELTA_DIRECTORY: '1' }).enabled, true);
  assert.equal(configStatus({}).directoryEnabled, false);
  assert.equal(configStatus({ VELTA_DIRECTORY: '1' }).directoryEnabled, true);
});

test('directory: a valid listing passes and has no price or money field', () => {
  const l = validateListing(good);
  assert.equal(l.slug, 'weather-now');
  assert.equal(l.endpoint, 'https://api.example.org/weather');
  for (const k of ['price', 'price_micro', 'payout', 'fee']) assert.throws(() => validateListing({ ...good, [k]: 1 }), /unknown field/);
});

test('directory: slugs are lowercase, 3-40 chars, no edge hyphens', () => {
  for (const s of ['ab', '-abc', 'abc-', 'ABC', 'a_b_c', 'x'.repeat(41)]) assert.throws(() => parseSlug(s));
  for (const s of ['abc', 'a-1', 'x'.repeat(40)]) assert.equal(parseSlug(s), s);
});

test('directory: endpoints must be public https hostnames, never Velta', () => {
  const refused = [
    'http://api.example.org/x',
    'https://localhost/x',
    'https://127.0.0.1/x',
    'https://[2606:4700::1]/x',
    'https://api.example.org:8443/x',
    'https://user:pw@api.example.org/x',
    'https://printer.local/x',
    'https://www.usevelta.xyz/api/mcp',
    'https://usevelta.xyz/x',
    'https://velta-app.vercel.app/x',
    'ftp://api.example.org/x',
    'not a url',
  ];
  for (const u of refused) assert.throws(() => parseEndpoint(u), /endpoint/, u);
  assert.equal(parseEndpoint('https://tools.example.com/run#frag'), 'https://tools.example.com/run');
});

test('directory: input schema must be an object schema under the size cap', () => {
  assert.equal(parseInputSchema(undefined), null);
  assert.deepEqual(parseInputSchema('{"type":"object"}'), { type: 'object' });
  assert.throws(() => parseInputSchema({ type: 'string' }));
  assert.throws(() => parseInputSchema('{nope'));
  assert.throws(() => parseInputSchema({ type: 'object', description: 'x'.repeat(DIRECTORY_LIMITS.maxSchemaBytes) }));
});

test('directory: edits are partial, slug is fixed, owners cannot set hidden', () => {
  assert.deepEqual(validateListing({ status: 'paused' }, { partial: true }), { status: 'paused' });
  assert.throws(() => validateListing({ slug: 'other' }, { partial: true }), /cannot be changed/);
  assert.throws(() => validateListing({ status: 'hidden' }, { partial: true }));
  assert.throws(() => validateListing({}, { partial: true }), /nothing to change/);
  assert.throws(() => validateListing({ ...good, status: 'paused' }), /starts active/);
});

const row = {
  id: 'tl_1', owner_id: 'u_secret', slug: 'weather-now', name: 'Weather now',
  description: 'Current weather for a city, as JSON.', endpoint: 'https://api.example.org/weather',
  input_schema: { type: 'object' }, homepage: null, status: 'active', calls: 3, created_at: '2026-12-20T00:00:00Z',
};

test('directory: public view hides the owner and the full endpoint', () => {
  const pub = shapeListing(row);
  assert.equal(pub.owner_id, undefined);
  assert.equal(pub.endpoint, undefined);
  assert.equal(pub.endpoint_host, 'api.example.org');
  assert.equal(pub.call, 'POST /api/directory/weather-now/call');
  assert.equal(shapeListing(row, { owner: true }).endpoint, row.endpoint);
  assert.ok(!JSON.stringify(shapeListing(row, { owner: true })).includes('u_secret'));
});

test('directory: search matches slug, name and description', () => {
  assert.ok(matchesQuery(row, 'WEATHER'));
  assert.ok(matchesQuery(row, 'city'));
  assert.ok(!matchesQuery(row, 'stocks'));
  assert.ok(matchesQuery(row, ''));
});

const pinned = { address: '93.184.215.14', family: 4 };
const fakeResolve = async () => pinned;

test('directory: a call POSTs the args once, with no caller identity, and commits to the bytes', async () => {
  const seen = [];
  const post = async (url, pin, body, headers) => {
    seen.push({ url: url.toString(), pin, body, headers });
    return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"temp_c":31}') };
  };
  const out = await callListing(row, { city: 'Jakarta' }, { callId: 'dc_1', resolve: fakeResolve, post });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].body, '{"city":"Jakarta"}');
  assert.equal(seen[0].pin, pinned);
  assert.equal(seen[0].headers['x-velta-listing'], 'weather-now');
  assert.ok(!Object.keys(seen[0].headers).some((h) => /authorization|cookie|user-id|email/i.test(h)));
  assert.deepEqual(out.result, { temp_c: 31 });
  assert.equal(out.ok, true);
  assert.equal(out.commitment, callCommitment({
    slug: 'weather-now', endpoint: row.endpoint, requestBody: '{"city":"Jakarta"}', responseBody: Buffer.from('{"temp_c":31}'), status: 200,
  }));
  assert.match(out.commitment, /^[0-9a-f]{64}$/);
  assert.equal(receiptModel('weather-now'), 'tool:weather-now');
});

test('directory: redirects, inactive listings, bad args and refused hosts all fail closed', async () => {
  const redirect = async () => ({ status: 302, headers: { location: 'http://169.254.169.254/' }, body: Buffer.alloc(0) });
  await assert.rejects(callListing(row, {}, { callId: 'x', resolve: fakeResolve, post: redirect }), { code: 'tool_redirected' });
  await assert.rejects(callListing({ ...row, status: 'paused' }, {}, { callId: 'x', resolve: fakeResolve }), { code: 'listing_unavailable' });
  await assert.rejects(callListing({ ...row, status: 'hidden' }, {}, { callId: 'x', resolve: fakeResolve }), { code: 'listing_unavailable' });
  await assert.rejects(callListing(row, [1, 2], { callId: 'x', resolve: fakeResolve }), { code: 'invalid_request' });
  await assert.rejects(callListing(row, { a: 'x'.repeat(DIRECTORY_LIMITS.maxArgsBytes) }, { callId: 'x', resolve: fakeResolve }), { code: 'request_too_large' });
  const privateHost = async () => { throw new Error('host resolves to a non-public address'); };
  await assert.rejects(callListing(row, {}, { callId: 'x', resolve: privateHost }), { code: 'tool_unreachable' });
  // An endpoint edited in the database to something unsafe is refused at call time.
  await assert.rejects(callListing({ ...row, endpoint: 'http://10.0.0.1/' }, {}, { callId: 'x', resolve: fakeResolve }), /endpoint/);
});

test('directory: text results are capped, JSON is parsed when it parses', () => {
  const big = shapeResult({ headers: { 'content-type': 'text/plain' }, body: Buffer.from('a'.repeat(DIRECTORY_LIMITS.maxTextChars + 5)) });
  assert.equal(big.format, 'text');
  assert.equal(big.truncated, true);
  assert.equal(big.result.length, DIRECTORY_LIMITS.maxTextChars);
  assert.deepEqual(shapeResult({ headers: {}, body: Buffer.from('[1,2]') }), { format: 'json', result: [1, 2] });
  assert.equal(shapeResult({ headers: { 'content-type': 'application/json' }, body: Buffer.from('{oops') }).format, 'text');
});

test('directory: deployable — imports nothing that .vercelignore drops', async () => {
  const fs = await import('node:fs');
  const ignored = fs.readFileSync(new URL('../.vercelignore', import.meta.url), 'utf8')
    .split('\n').map((l) => l.trim()).filter((l) => l.startsWith('lib/'));
  for (const f of ['lib/directory.js', 'lib/directory-call.js', 'lib/mcp-account.js', 'lib/core.js']) {
    const src = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    for (const m of src.matchAll(/from '\.\/([^']+)'/g)) assert.ok(!ignored.includes('lib/' + m[1]), `${f} imports ignored lib/${m[1]}`);
  }
});

test('directory: commitment equals canonical JSON from lib/receipts.js', async () => {
  const { canonicalJson } = await import('../lib/receipts.js');
  const crypto = await import('node:crypto');
  const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const c = callCommitment({ slug: 'a-b', endpoint: 'https://x.example/', requestBody: '{}', responseBody: Buffer.from('ok'), status: 200 });
  const expect = h('velta:directory-call:v1\n' + canonicalJson({ endpoint: 'https://x.example/', request_sha256: h('{}'), response_sha256: h(Buffer.from('ok')), slug: 'a-b', status: 200 }));
  assert.equal(c, expect);
});

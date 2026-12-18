import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openApiSpec } from '../lib/openapi.js';
import { apiDocs } from '../lib/tools-docs.js';

test('openapi: valid 3.1 shape built from the docs source', () => {
  const s = openApiSpec({});
  const d = apiDocs({});
  assert.equal(s.openapi, '3.1.0');
  assert.equal(s.info.title, d.name);
  assert.equal(s.info.version, d.version);
  assert.deepEqual(s.servers, [{ url: 'https://www.usevelta.xyz' }]);
  for (const p of ['/api/v1/models', '/api/v1/chat/completions', '/api/tools/{name}', '/api/mcp', '/api/seals', '/openapi.json']) {
    assert.ok(s.paths[p], p);
  }
  // Every documented non-disabled endpoint is in the spec.
  for (const e of d.endpoints) {
    if (e.status === 'disabled') continue;
    const p = e.path.replace('<name>', '{name}');
    assert.ok(s.paths[p]?.[e.method.toLowerCase()], `${e.method} ${p}`);
  }
  // Every tool has its input schema, and the path enum lists them all.
  for (const t of d.tools) assert.ok(s.components.schemas[t.name], t.name);
  assert.deepEqual(s.paths['/api/tools/{name}'].post.parameters[0].schema.enum, d.tools.map((t) => t.name));
  // All $refs resolve.
  const refs = JSON.stringify(s).match(/#\/components\/schemas\/[A-Za-z0-9_]+/g) || [];
  for (const r of refs) assert.ok(s.components.schemas[r.split('/').pop()], r);
});

test('openapi: no payment, billing or operator routes are published', () => {
  const paths = Object.keys(openApiSpec({}).paths).join(' ');
  assert.doesNotMatch(paths, /billing|deposit|stripe|operator|wallet|x402|agents\/pay|vault-test/);
});

test('openapi: chat request accepts exactly the fields the server accepts', async () => {
  const policy = await readFile(new URL('../lib/policy.js', import.meta.url), 'utf8');
  const fields = policy.match(/ALLOWED_FIELDS = new Set\(\[([^\]]+)\]/)[1].match(/'([a-z_]+)'/g).map((x) => x.slice(1, -1)).sort();
  const spec = Object.keys(openApiSpec({}).components.schemas.ChatCompletionRequest.properties).sort();
  assert.deepEqual(spec, fields);
});

test('openapi: linked from the landing page, docs page and README', async () => {
  const landing = await readFile(new URL('../public/landing.html', import.meta.url), 'utf8');
  const docs = await readFile(new URL('../app/docs/page.jsx', import.meta.url), 'utf8');
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(landing, /<link rel="service-desc" type="application\/openapi\+json" href="\/openapi.json">/);
  assert.match(landing, /href="\/openapi.json">OpenAPI<\/a>/);
  assert.match(docs, /href="\/openapi.json"/);
  assert.match(readme, /openapi\.json/);
});

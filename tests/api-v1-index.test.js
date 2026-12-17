import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('GET /api/v1 index route exists and maps real endpoints', async () => {
  const src = await readFile(new URL('../app/api/v1/route.js', import.meta.url), 'utf8');
  assert.match(src, /export async function GET/);
  assert.match(src, /Velta API/);
  assert.match(src, /\/api\/v1\/chat\/completions/);
  assert.match(src, /\/api\/v1\/models/);
  assert.match(src, /Bearer <Velta key>/);
  assert.match(src, /fee: FEE/);
  assert.match(src, /docs: '\/docs'/);
});

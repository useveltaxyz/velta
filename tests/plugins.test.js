import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = new URL('..', import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(`${root}public/plugins/manifest.json`, 'utf8'));

test('plugins: manifest is honest and hashes match the tarballs on disk', () => {
  assert.match(manifest.published, /Not on npm/);
  assert.match(manifest.not_live, /not live/);
  assert.equal(manifest.packages.length, 4);
  for (const p of manifest.packages) {
    const file = `${root}public/plugins/${p.file}`;
    assert.equal(statSync(file).size, p.bytes, p.file);
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), p.sha256, p.file);
    assert.ok(p.install.includes('www.usevelta.xyz'), p.file);
    assert.doesNotMatch(p.install, /npm install (velta|@velta)/, 'never a registry name');
  }
});

test('plugins: no .env, key or secret file in any tarball', () => {
  for (const p of manifest.packages) {
    const list = execFileSync('tar', ['-tzf', `${root}public/plugins/${p.file}`], { encoding: 'utf8' }).trim().split('\n');
    assert.deepEqual(list, p.contents, p.file);
    for (const f of list) assert.doesNotMatch(f, /(^|\/)\.env($|\.)|\.key$|\.pem$|secret|credential/i, f);
  }
});

test('plugins: vendored SDK copies are byte-identical to the SDK', () => {
  const sdk = readFileSync(`${root}packages/sdk/src/index.js`);
  for (const p of ['elizaos-plugin', 'virtuals-game'])
    assert.ok(readFileSync(`${root}packages/${p}/src/sdk.js`).equals(sdk), p);
});

test('plugins: Claude Code manifest + MCP config shape', () => {
  const m = JSON.parse(readFileSync(`${root}packages/claude-plugin/.claude-plugin/plugin.json`, 'utf8'));
  assert.equal(m.name, 'velta');
  const cfg = JSON.parse(readFileSync(`${root}packages/claude-plugin/.mcp.json`, 'utf8'));
  // A url entry without type is read as stdio and dropped by Claude Code.
  assert.deepEqual(cfg.mcpServers.velta, { type: 'http', url: 'https://www.usevelta.xyz/api/mcp' });
});

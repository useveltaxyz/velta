// Pack the public tarballs into ../public/plugins/ and write manifest.json.
// Optional output override for staging/CI: `node build-tarballs.mjs <dir>`
// (or VELTA_PLUGINS_OUT=<dir>) — same tarballs + manifest, different folder.
// No npm publish, no registry, no account: `npm pack` is local only.
// Refuses to ship any .env / key / secret-looking file.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, statSync, rmSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ? path.resolve(process.argv[2])
  : process.env.VELTA_PLUGINS_OUT ? path.resolve(process.env.VELTA_PLUGINS_OUT)
  : path.join(here, '..', 'public', 'plugins');
const SITE = 'https://www.usevelta.xyz';
mkdirSync(out, { recursive: true });

// One version across every package; refuse to pack a mismatched set.
const VERSION = JSON.parse(readFileSync(path.join(here, 'sdk/package.json'), 'utf8')).version;
for (const p of ['elizaos-plugin/package.json', 'virtuals-game/package.json',
                 'claude-plugin/.claude-plugin/plugin.json']) {
  const v = JSON.parse(readFileSync(path.join(here, p), 'utf8')).version;
  if (v !== VERSION) throw new Error(`version mismatch: ${p} is ${v}, sdk is ${VERSION}`);
}
// Drop tarballs from older versions so the folder never serves stale builds.
for (const name of readdirSync(out))
  if (/^velta-.*\.(tgz|tar\.gz)$/.test(name)) rmSync(path.join(out, name));

// Adapters vendor the SDK so each tarball installs standalone.
for (const p of ['elizaos-plugin', 'virtuals-game'])
  copyFileSync(path.join(here, 'sdk/src/index.js'), path.join(here, p, 'src/sdk.js'));

const FORBIDDEN = /(^|\/)\.env($|\.)|\.key$|\.pem$|secret|credential/i;
function checkListing(file) {
  const list = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).trim().split('\n');
  const bad = list.filter((f) => FORBIDDEN.test(f));
  if (bad.length) throw new Error(`refusing ${file}: forbidden entries ${bad.join(', ')}`);
  const body = execFileSync('tar', ['-xzOf', file], { encoding: 'utf8', maxBuffer: 8 << 20 });
  if (/sk-or-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(body))
    throw new Error(`refusing ${file}: secret-looking content`);
  return list;
}
const meta = (file) => ({
  file: path.basename(file),
  url: `${SITE}/plugins/${path.basename(file)}`,
  bytes: statSync(file).size,
  sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
  contents: checkListing(file),
});

const packages = [];
for (const [dir, blurb, tested] of [
  ['sdk', 'Dependency-free JS client: read-only MCP, tools and catalog, plus Velta-key chat.',
   'Live read-only smoke against production. Chat completion unproven in smoke.'],
  ['elizaos-plugin', 'ElizaOS plugin: VELTA_STATUS, VELTA_MODELS, VELTA_CHAT, VELTA_TOOL_CALL, status provider.',
   'Real @elizaos/core 2.0.5 AgentRuntime: registerPlugin, live handler, callback, provider.'],
  ['virtuals-game', 'Virtuals GAME worker: velta_status, velta_models, velta_chat, velta_tool_call.',
   'Real @virtuals-protocol/game 0.1.14 GameWorker and GameFunction.execute() live call. Full GameAgent run needs your GAME API key.'],
]) {
  const pkg = JSON.parse(readFileSync(path.join(here, dir, 'package.json'), 'utf8'));
  const name = execFileSync('npm', ['pack', '--pack-destination', out, '--silent'],
    { cwd: path.join(here, dir), encoding: 'utf8' }).trim().split('\n').pop();
  packages.push({ id: dir, name: pkg.name, version: pkg.version, license: pkg.license, description: blurb, tested,
    install: `npm install ${pkg.name}`, install_tarball: `npm install ${SITE}/plugins/${name}`,
    npm: `https://www.npmjs.com/package/${pkg.name}`, ...meta(path.join(out, name)) });
}

// Claude Code plugin: plain tarball, top folder `velta/` for --plugin-dir.
const claudeFile = path.join(out, `velta-claude-plugin-${VERSION}.tar.gz`);
rmSync(claudeFile, { force: true });
execFileSync('tar', ['-czf', claudeFile, '--transform', 's,^claude-plugin,velta,',
  'claude-plugin/.claude-plugin/plugin.json', 'claude-plugin/.mcp.json',
  'claude-plugin/cursor.mcp.json', 'claude-plugin/README.md', 'claude-plugin/LICENSE'], { cwd: here });
packages.push({ id: 'claude-plugin', name: 'velta (Claude Code plugin)', version: VERSION, license: 'MIT',
  description: 'Read-only MCP tools in Claude Code: model catalog, route preview, public web fetch, chain reads. No account, no key.',
  tested: 'Claude Code 2.1.350: plugin validate passed, --plugin-dir MCP Connected. Official MCP SDK 1.32.2 listed the tools live at test time and called one live.',
  install: `claude mcp add --transport http velta ${SITE}/api/mcp`,
  install_plugin: `curl -LO ${SITE}/plugins/velta-claude-plugin-${VERSION}.tar.gz && tar -xzf velta-claude-plugin-${VERSION}.tar.gz && claude --plugin-dir ./velta`,
  ...meta(claudeFile) });

const manifest = {
  name: 'Velta plugins', site: SITE, version: VERSION, license: 'MIT',
  published: 'On npm as velta-sdk, velta-elizaos-plugin and velta-virtuals-game, and as the same tarballs on Velta\'s own site, with source in packages/ of github.com/useveltaxyz/velta. The Claude Code plugin is a tarball only. No marketplace or plugin-directory listing.',
  auth: 'Read-only tools, MCP and catalog need no account. Chat uses a Velta key: free models, and paid models from a daily pool Velta funds. Velta charges no fee and adds no markup — not now, not later.',
  not_live: 'Public Velta login, keys, free models and the sponsored paid-model pool are live; top-ups, money balance and payments are not live and no money is accepted. Nothing here signs transactions or moves funds.',
  mcp: { url: `${SITE}/api/mcp`, transport: 'JSON-RPC 2.0 over HTTP (POST), stateless, no SSE', tools: 23, auth: 'none' },
  packages,
};
writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
for (const p of packages) console.log(p.file, p.bytes, p.sha256.slice(0, 16), p.contents.join(' '));
console.log('manifest.json written');

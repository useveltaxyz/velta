# Velta packages

Version 0.3.2. The packages in this folder are MIT-licensed (a
`LICENSE` file ships in every tarball); that license covers these
packages only, not the Velta site or API.
On npm as `velta-sdk`, `velta-elizaos-plugin` and `velta-virtuals-game`,
and as tarballs on Velta's own site — https://www.usevelta.xyz/plugins
(`public/plugins/` + `manifest.json` with SHA-256). Source:
https://github.com/useveltaxyz/velta/tree/main/packages. The Claude Code
plugin is a tarball plus `claude mcp add`; it is not in any marketplace.
Read-only tools/MCP/catalog need no account; chat uses a Velta key
(`vk_live_`, `VELTA_API_KEY` in the plugins): free models, and paid models
from a daily pool Velta funds. Velta charges no fee and adds no markup —
not now, not later. Top-ups, money balance and payments are not live, and
no money is accepted.

| Package | Runtime-tested 2026-12-17 |
|---|---|
| `sdk/` | Live read-only smoke (`live-smoke.mjs`): status, MCP tools live at test time, REST chain status, catalog 447 |
| `claude-plugin/` | Claude Code 2.1.350 `plugin validate` passed; `--plugin-dir` MCP Connected; official MCP SDK 1.32.2 listed the tools live at test time + live call |
| `elizaos-plugin/` | Real `@elizaos/core` 2.0.5 `AgentRuntime.registerPlugin`, live handler + callback + provider |
| `virtuals-game/` | Real `@virtuals-protocol/game` 0.1.14 `GameWorker`/`GameFunction.execute()` live call |

Unproven everywhere: a successful chat completion through these packages
(needs a real Velta key), a full GAME agent run (GAME API key), an ElizaOS
model choosing actions itself.

Adapters vendor `sdk/src/index.js` as `src/sdk.js` so each tarball installs
standalone; `build-tarballs.mjs` re-syncs the copies, packs, verifies no
`.env`/secret files, refuses a version mismatch between packages, drops
tarballs from older versions, and writes the manifest.

```sh
node --test sdk/tests/*.test.js elizaos-plugin/tests/*.test.js virtuals-game/tests/*.test.js
node live-smoke.mjs                 # live, read-only, no key, no spend
node build-tarballs.mjs             # -> ../public/plugins/ (site tarballs)
node build-tarballs.mjs /tmp/stage  # staging copy, does not touch public/
```

## Publish-ready, not published

Each npm package carries publish metadata (`name`, `version`, `license`,
`author`, `keywords`, `files`, `exports` + `types` — hand-written
`src/index.d.ts` in all three — `engines`, `publishConfig.access: public`,
`prepublishOnly` tests). Full status table, GitHub-ready steps and the exact
manual publish sequence: `PUBLISH_CHECKLIST.md`. The one field deliberately
missing is `repository`:
no public repo exists yet, and a made-up URL would be worse than none. Add it
the day the repo exists, e.g.
`"repository": {"type": "git", "url": "git+https://github.com/<owner>/<repo>.git", "directory": "packages/sdk"}`.

Checked 2026-12-17: this machine is logged in to neither npm
(`npm whoami` -> ENEEDAUTH) nor GitHub (`gh auth status` -> not logged in), so
nothing was published and no account was created. The names `velta-sdk`,
`velta-elizaos-plugin` and `velta-virtuals-game` all returned 404 from the
npm registry at check time, i.e. they looked unregistered — that is not a
reservation, and availability must be re-checked at publish time. Exact
manual steps are in the root `README.md` publish section. Before publishing,
the operator should also confirm the MIT license and the `Velta` copyright
holder line in each `LICENSE`.

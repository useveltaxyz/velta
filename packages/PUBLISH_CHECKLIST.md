# Velta packages — publish & GitHub checklist (nothing published yet)

State at 2026-12-18: four packages, version 0.2.2, MIT, distributed as
tarballs on Velta's own site (`/plugins` + SHA-256 manifest). **Not on npm,
no GitHub repo, no marketplace/directory listing, no accounts created.**
Velta charges no fee and adds no markup, ever. Chat is the public free
tier (Velta key `vk_live_`, verified $0 free models only); top-ups, money
balance and payments are not live, public top-up is
closed pending external audit, and no money is accepted. No README, listing
or package description may claim otherwise.

## Metadata status per npm package

| Field | `velta-sdk` | `velta-elizaos-plugin` | `velta-virtuals-game` |
|---|---|---|---|
| name / version | ✅ 0.2.2 | ✅ 0.2.2 | ✅ 0.2.2 |
| description / keywords / author / homepage | ✅ | ✅ | ✅ |
| license (+ `LICENSE` file in tarball) | ✅ MIT | ✅ MIT | ✅ MIT |
| `files` allowlist (`src`, `README.md`, `LICENSE`) | ✅ | ✅ | ✅ |
| `exports` (+ `types`) | ✅ `src/index.js` + `src/index.d.ts` | ✅ `src/index.js` + `src/index.d.ts` | ✅ `src/index.js` + `src/index.d.ts` |
| `engines` / `sideEffects` / `publishConfig.access` | ✅ | ✅ | ✅ |
| `prepublishOnly` tests | ✅ | ✅ | ✅ |
| `repository` | ⛔ blocked: no public repo exists | ⛔ same | ⛔ same |

`repository` is the one deliberately missing field. A made-up URL would be
worse than none, so it stays absent until a real repo exists; then add, per
package (adjust `directory`):

```json
"repository": {"type": "git", "url": "git+https://github.com/<owner>/<repo>.git", "directory": "packages/sdk"}
```

The Claude Code plugin is not an npm package: `.claude-plugin/plugin.json`
(name/version/description/author/homepage/keywords/license) + `.mcp.json` +
`cursor.mcp.json` + README + LICENSE. Directory submission additionally
needs an icon and a finished, declared privacy-policy URL (`/privacy` is
still a draft) — until then it stays a direct tarball + `claude mcp add`.

## Before anything is published (operator, manual)

- [ ] Confirm the MIT license and the `Velta` copyright-holder line in every
      `packages/*/LICENSE`, and that the operator may publish under the
      `velta-*` names.
- [ ] Re-check npm name availability at publish time (`npm view velta-sdk
      version` etc.; 404 = still free). A 2026-12-17 check saw all three
      names unregistered — that reserves nothing. If taken, use a scope
      (`@<scope>/velta-sdk`) and update `name` + every README install line.
- [ ] Decide version: publishing 0.2.2 as-is, or bump all four packages
      together (the tarball builder refuses a version mismatch).
- [ ] Run the checks below and read the `npm pack --dry-run` file lists —
      no `.env*`, keys, secrets, tests or stray files in any tarball.

## GitHub-ready steps (operator creates the account/repo; nobody else)

- [ ] Create/choose the GitHub account or org, enable 2FA. Credentials never
      be shared in messages.
- [ ] Create the public repo; decide scope first (packages only, or the
      whole site). If the whole site: audit history and tree for secrets
      before the first push — `.env*` is gitignored at the root, but verify,
      and never push operator keys, wallet files or `.vercel/`.
- [x] No root `LICENSE`: the plugins/packages in `packages/` are MIT
      (each carries its own `LICENSE`); the site, API and rest of the
      repo are not MIT-licensed. Keep the README wording that says so,
      plus the no-fee / free-tier / top-up-closed wording and
      `.gitignore` coverage for `node_modules`, `.next`, `.env*`.
- [ ] Add the real `repository` field to each `package.json` (above), add
      `bugs`/`homepage` only if they point at real, monitored places.
- [ ] Optional: GitHub Actions running `node --test` for the three package
      test suites on push; npm provenance (`--provenance`) once publishing
      from CI with OIDC is set up.
- [ ] Rebuild site tarballs after any metadata change
      (`node packages/build-tarballs.mjs`) so shipped metadata matches, and
      re-verify `/plugins` + manifest hashes on the real domain after deploy.

## npm publish steps (operator, after the above)

- [ ] `npm login` on the operator's machine (2FA on), verify `npm whoami`.
- [ ] Per package: `npm pack --dry-run`, then `npm publish --dry-run`, then
      `npm publish --access public` (`prepublishOnly` runs its tests).
- [ ] Verify each package page: README renders, install line works from a
      clean folder, license shows MIT, no money-balance claim anywhere.
- [ ] Same pass: update "Not on npm" lines in `packages/*/README.md`,
      `packages/README.md`, `app/plugins/page.jsx` and the manifest builder,
      rebuild tarballs, deploy, verify live. Until that pass, the tarball
      install lines stay the only install instructions.

## Local verification commands (no account, no publish)

```sh
cd packages
node --test sdk/tests/*.test.js elizaos-plugin/tests/*.test.js virtuals-game/tests/*.test.js
for d in sdk elizaos-plugin virtuals-game; do (cd $d && npm pack --dry-run); done
node build-tarballs.mjs /tmp/velta-plugins-stage   # staging, does not touch public/
```

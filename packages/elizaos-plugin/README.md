# velta-elizaos-plugin

> **Not on npm.** This tarball is published on Velta's own site only —
> https://www.usevelta.xyz/plugins — and the package name inside it is just the local install
> name. Read-only tools, MCP and catalog need no account. Chat is BYOK: your
> own OpenRouter key, OpenRouter bills you directly, and Velta charges no
> fee and adds no markup — not now, not later. The public free tier (Google
> login, Velta keys, free models) is live; top-ups, money balance and
> payments are **not live**, and no money is accepted.
> Nothing here signs transactions or moves funds.

```sh
npm install https://www.usevelta.xyz/plugins/velta-elizaos-plugin-0.2.1.tgz
```

```js
import { createVeltaPlugin } from 'velta-elizaos-plugin';
// OPENROUTER_API_KEY (only for VELTA_CHAT), optional VELTA_BASE_URL, VELTA_MODEL
const plugin = createVeltaPlugin();
await runtime.registerPlugin(plugin);
```

Actions: `VELTA_STATUS`, `VELTA_MODELS`, `VELTA_CHAT` (BYOK, validates false
without `OPENROUTER_API_KEY`), `VELTA_TOOL_CALL` (one read-only MCP tool).
Provider: `VELTA_STATUS_PROVIDER`, empty when Velta is unreachable. The SDK
is vendored in the tarball, so there are no dependencies to resolve.

Tested 2026-12-17 with the real `@elizaos/core` 2.0.5 `AgentRuntime`:
`registerPlugin` accepted it (4 actions, 1 provider), a live
`VELTA_TOOL_CALL` for `velta_chain_status` returned Robinhood Chain block
data through the handler and callback, and `VELTA_CHAT` validated false with
no key. Not tested: a full agent conversation with a model provider choosing
the actions itself, and a paid BYOK completion.

## Requirements and license

Node >= 20, ESM only, zero runtime dependencies (the Velta SDK is vendored
in the tarball; the host framework — ElizaOS / Virtuals GAME — is yours).
Actions are read-only except `VELTA_CHAT`, which is BYOK-only in this plugin: it does not use a Velta free-tier key and there is no money balance behind it.
MIT — see `LICENSE`. Velta charges no fee and adds no markup, ever.

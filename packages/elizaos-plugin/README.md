# velta-elizaos-plugin

> On npm as `velta-elizaos-plugin`, with the same tarball on https://www.usevelta.xyz/plugins
> (SHA-256 in the manifest) and the source in
> https://github.com/useveltaxyz/velta/tree/main/packages/elizaos-plugin.
> Read-only tools, MCP and catalog need no account. Chat uses a Velta key
> (`vk_live_`, Google sign-in): free models within the free tier, and paid
> models from a daily pool Velta funds (pool credits have no cash value).
> Velta charges no fee and adds no markup — not now, not later.
> Top-ups, money balance and payments are **not live**, and no money is
> accepted.
> Nothing here signs transactions or moves funds.

```sh
npm install velta-elizaos-plugin
# or the tarball:
npm install https://www.usevelta.xyz/plugins/velta-elizaos-plugin-0.3.2.tgz
```

```js
import { createVeltaPlugin } from 'velta-elizaos-plugin';
// VELTA_API_KEY (vk_live_, only for VELTA_CHAT), optional VELTA_BASE_URL, VELTA_MODEL
const plugin = createVeltaPlugin();
await runtime.registerPlugin(plugin);
```

Actions: `VELTA_STATUS`, `VELTA_MODELS`, `VELTA_CHAT` (Velta-key free
tier, validates false without `VELTA_API_KEY`), `VELTA_TOOL_CALL` (one
read-only MCP tool).
Provider: `VELTA_STATUS_PROVIDER`, empty when Velta is unreachable. The SDK
is vendored in the tarball, so there are no dependencies to resolve.

Tested 2026-12-17 with the real `@elizaos/core` 2.0.5 `AgentRuntime`:
`registerPlugin` accepted it (4 actions, 1 provider), a live
`VELTA_TOOL_CALL` for `velta_chain_status` returned Robinhood Chain block
data through the handler and callback, and `VELTA_CHAT` validated false with
no key. Not tested: a full agent conversation with a model provider choosing
the actions itself, and a free-tier `VELTA_CHAT` completion.

## Requirements and license

Node >= 20, ESM only, zero runtime dependencies (the Velta SDK is vendored
in the tarball; the host framework — ElizaOS / Virtuals GAME — is yours).
Actions are read-only except `VELTA_CHAT`, which uses a Velta key (`vk_live_`): free models, or paid models from Velta's sponsored daily pool. There is no money balance behind it.
MIT — see `LICENSE`. Velta charges no fee and adds no markup, ever.

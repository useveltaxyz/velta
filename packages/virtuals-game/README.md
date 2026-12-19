# velta-virtuals-game

> On npm as `velta-virtuals-game`, with the same tarball on https://www.usevelta.xyz/plugins
> (SHA-256 in the manifest) and the source in
> https://github.com/useveltaxyz/velta/tree/main/packages/virtuals-game.
> Read-only tools, MCP and catalog need no account. Chat uses a Velta key
> (`vk_live_`, Google sign-in): free models within the free tier, and paid
> models from a daily pool Velta funds (pool credits have no cash value).
> Velta charges no fee and adds no markup — not now, not later.
> Top-ups, money balance and payments are **not live**, and no money is
> accepted.
> Nothing here signs transactions or moves funds.

```sh
npm install velta-virtuals-game
# or the tarball:
npm install https://www.usevelta.xyz/plugins/velta-virtuals-game-0.3.2.tgz
```

```js
import { GameFunction, GameWorker, ExecutableGameFunctionResponse,
          ExecutableGameFunctionStatus } from '@virtuals-protocol/game';
import { createVeltaGameWorker } from 'velta-virtuals-game';

const worker = createVeltaGameWorker({
  GameFunction, GameWorker, ExecutableGameFunctionResponse, ExecutableGameFunctionStatus,
  apiKey: process.env.VELTA_API_KEY, // vk_live_, only for velta_chat (env is also read directly)
});
// add `worker` to your GameAgent workers
```

Functions: `velta_status`, `velta_models`, `velta_chat` (Velta-key free tier),
`velta_tool_call` (read-only MCP). Failures return `Failed` feedback instead
of throwing. The GAME classes are injected, never imported, so this package
pins no GAME version; the Velta SDK is vendored in the tarball.

Tested 2026-12-17 with the real `@virtuals-protocol/game` 0.1.14: a real
`GameWorker` of real `GameFunction`s, `toJSON()`, the SDK's own
`execute({tool: {value}, ...})` path calling live `velta_route_preview`
(`done`), `getEnvironment()`, and `velta_chat` failing cleanly with no key.
Not tested: a full `GameAgent` run — that needs your own GAME API key.

## Requirements and license

Node >= 20, ESM only, zero runtime dependencies (the Velta SDK is vendored
in the tarball; the host framework — ElizaOS / Virtuals GAME — is yours).
Functions are read-only except `velta_chat`, which uses a Velta key (`vk_live_`): free models, or paid models from Velta's sponsored daily pool. It does not spend a Velta money balance (none is live) and top-up is closed.
MIT — see `LICENSE`. Velta charges no fee and adds no markup, ever.

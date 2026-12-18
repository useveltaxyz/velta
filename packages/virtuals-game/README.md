# velta-virtuals-game

> **Not on npm.** This tarball is published on Velta's own site only —
> https://www.usevelta.xyz/plugins — and the package name inside it is just the local install
> name. Read-only tools, MCP and catalog need no account. Chat uses a
> Velta key (`vk_live_`) on the public free tier (Google login, free models
> only), and Velta charges no fee and adds no markup — not now, not later.
> Top-ups, money balance and payments are **not live**, and no money is
> accepted.
> Nothing here signs transactions or moves funds.

```sh
npm install https://www.usevelta.xyz/plugins/velta-virtuals-game-0.2.2.tgz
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
Functions are read-only except `velta_chat`, which uses a Velta free-tier key (`vk_live_`, free models only); it does not spend a Velta money balance (none is live) and top-up is closed.
MIT — see `LICENSE`. Velta charges no fee and adds no markup, ever.

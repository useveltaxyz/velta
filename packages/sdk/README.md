# velta-sdk

> On npm as `velta-sdk`, with the same tarball on https://www.usevelta.xyz/plugins
> (SHA-256 in the manifest) and the source in
> https://github.com/useveltaxyz/velta/tree/main/packages/sdk.
> Read-only tools, MCP and catalog need no account. Chat uses a Velta key
> (`vk_live_`, Google sign-in): free models within the free tier, and paid
> models from a daily pool Velta funds (pool credits have no cash value).
> Velta charges no fee and adds no markup — not now, not later.
> Top-ups, money balance and payments are **not live**, and no money is
> accepted.
> Nothing here signs transactions or moves funds.

Dependency-free ESM client (Node >= 20 or any fetch runtime).

```sh
npm install velta-sdk
# or the tarball:
npm install https://www.usevelta.xyz/plugins/velta-sdk-0.3.2.tgz
```

```js
import { VeltaClient } from 'velta-sdk';

const velta = new VeltaClient({ apiKey: process.env.VELTA_API_KEY }); // vk_live_ key
await velta.status();                       // GET /api/status (public)
await velta.tools.list();                   // MCP tools/list, 23 read-only tools
await velta.tools.call('velta_route_preview', { prompt: 'Hello', mode: 'cheap' });
await velta.catalog({ sort: 'prompt_price', limit: 5 });
await velta.chatText('Hello');              // Velta key; free model by default
```

A Velta key (`vk_live_`, from Google sign-in on the site) calls free
models within 10 requests per account per UTC day (shared 20/min, 50/day),
and paid models from a pool Velta funds: up to $2 of model cost per UTC day
across all accounts and $1 per account. Max 5 keys per account. There is
no money balance to spend and nothing to top up; live limits are on
https://www.usevelta.xyz/status.

Your Velta key is sent **only** to the chat endpoint
(`/api/v1/chat/completions`) — never to status, catalog, route preview,
REST tools or MCP (covered by a test).
Errors throw `VeltaError` with `.status`, `.code`, `.data`.

Also: `mcpInitialize()`, `mcpRequest(method, params)`, `restToolsList()`,
`restToolCall(name, args)`, `models()`, `routePreview(...)`. `chat()` and
`chatText()` use your Velta key (`vk_live_`): free models, or paid models
from the sponsored pool, no fee.

Tested 2026-12-17 against production, read-only: status, MCP initialize +
the tools live at test time + route preview, REST chain status (Robinhood
Chain 4663) and catalog. A chat completion was not part of that read-only
smoke.

## Requirements and license

Node >= 20 (or any runtime with `fetch`), ESM only, zero dependencies.
MIT — see `LICENSE`. Velta charges no fee and adds no markup, ever.

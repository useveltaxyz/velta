# velta-sdk

> **Not on npm.** This tarball is published on Velta's own site only —
> https://www.usevelta.xyz/plugins — and the package name inside it is just the local install
> name. Read-only tools, MCP and catalog need no account. Chat is BYOK: your
> own OpenRouter key, OpenRouter bills you directly, and Velta charges no
> fee and adds no markup — not now, not later. The public free tier (Google
> login, Velta keys, free models) is live; top-ups, money balance and
> payments are **not live**, and no money is accepted.
> Nothing here signs transactions or moves funds.

Dependency-free ESM client (Node >= 20 or any fetch runtime).

```sh
npm install https://www.usevelta.xyz/plugins/velta-sdk-0.2.1.tgz
```

```js
import { VeltaClient } from 'velta-sdk';

const velta = new VeltaClient({ openRouterKey: process.env.OPENROUTER_API_KEY });
await velta.status();                       // GET /api/status (public)
await velta.tools.list();                   // MCP tools/list, 22 read-only tools
await velta.tools.call('velta_route_preview', { prompt: 'Hello', mode: 'cheap' });
await velta.catalog({ sort: 'prompt_price', limit: 5 });
await velta.byokChatText('Hello');          // your key, velta/auto by default
```

Free tier instead of BYOK — a Velta key (`vk_live_`, from Google sign-in on
the site) calls verified $0 free models only, within 10 requests per
account per UTC day (shared 20/min, 50/day) and max 5 keys per account.
There is no money balance to spend and nothing to top up:

```js
const free = new VeltaClient({ apiKey: process.env.VELTA_API_KEY });
await free.chatText('Hello');               // free models only, $0, no fee
```

Your OpenRouter key is sent **only** to the BYOK chat endpoint — never to
status, catalog, route preview, REST tools or MCP (covered by a test).
Errors throw `VeltaError` with `.status`, `.code`, `.data`.

Also: `mcpInitialize()`, `mcpRequest(method, params)`, `restToolsList()`,
`restToolCall(name, args)`, `byokModels()`, `byokChat(body)`, `models()`,
`routePreview(...)`. `chat()` targets the Velta-key free tier (your `vk_live_` key, free
models only, no fee); `byokChat()` uses your own OpenRouter key instead.

Tested 2026-12-17 against production, read-only: status, MCP initialize +
the tools live at test time + route preview, REST chain status (Robinhood Chain 4663), catalog,
BYOK model list, and a malformed key rejected with `401 byok_key_malformed`.
A successful paid completion was not run — that needs a real key of yours.

## Requirements and license

Node >= 20 (or any runtime with `fetch`), ESM only, zero dependencies.
MIT — see `LICENSE`. Velta charges no fee and adds no markup, ever; BYOK
usage is billed by OpenRouter to your own key, and the free tier is $0.

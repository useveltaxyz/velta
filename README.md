# Velta

[![Velta on HEY Research Lab](https://heyresearch.xyz/api/badge/velta)](https://heyresearch.xyz/project/velta?utm_source=badge&utm_medium=readme)

The money layer for AI agents. One balance, one Velta key: agents spend
under limits you set, with per-agent budgets, model allowlists, and
receipts for every call.

Live at https://www.usevelta.xyz — public free tier: sign in with
Google, create a Velta key, and call free models (10 free
requests per account per UTC day, up to 5 keys per account) or paid
models from a shared sponsored pool Velta funds (up to $2 per UTC day
across all accounts, up to $1 per account per day). Velta charges no
fee and adds no markup.

- **Official token.** $VELTA is the only Velta token, contract
  `0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504` on Robinhood Chain (4663). Any other token using the Velta
  name is not ours. The token is separate from the product: it is not
  a payment method, credit or balance inside Velta.
- **Free to use, no top-ups.** Velta pays for every call within daily
  limits. There is no money balance, top-up or payment, and none is
  planned. Paid models run from the sponsored pools above, whose
  credits have no cash value.
- **On-chain seals.** Receipts are sealed by the hour: a Merkle root of
  each completed hour is written to Robinhood Chain (4663). A seal pass
  runs after model calls and once a day from Vercel Cron
  (`/api/cron/seal`, needs `CRON_SECRET`), so receipts are sealed within a
  day even when it is quiet. See
  https://www.usevelta.xyz/status and `/api/seals`.
- **ERC-8004 identity and daily statements.** Velta's registration file
  (ERC-8004 registration-v1) is served at
  `/.well-known/agent-registration.json`. Once Velta is registered in the
  official Identity Registry on Robinhood Chain and `VELTA_ERC8004_AGENT_ID`
  is set, each UTC day with sealed receipts gets one statement: the Merkle
  root over that day's seal roots plus seal, receipt and cost totals, written
  from the seal wallet. See `/api/statements`.
- **Web search** is available through Tavily for agents that need it.
- Sub-agents with their own limits, an MCP server, and read-only
  tools are included. Calls use your Velta key.
- **API description.** OpenAPI 3.1 at
  https://www.usevelta.xyz/openapi.json, generated from the same source as
  `/docs` and `GET /api/docs`.

Safety properties in code:

- A small model allowlist, text-only messages, strict request fields, no
  tools, images or provider passthrough. Streaming settles the exact cost
  when the stream ends.
- Verified non-negative catalog pricing. Sentinel, free, incomplete or
  unavailable pricing fails closed.
- Postgres functions lock rows and atomically reserve a conservative maximum
  cost against balance or agent budget, key cap and daily cap before upstream.
  Settlement charges actual usage only (Velta takes no fee and adds no markup) and returns the excess in the same
  transaction. Upstream failure refunds the hold. Abandoned holds older than
  15 minutes are released on a later reservation.
- 64 KiB request limit, database rate limits, loop breaker, idempotency keys
  and a global kill switch.
- Prompts and answers are not stored. An idempotent replay therefore returns
  409 with the receipt instead of replaying the answer or charging again.

## Exact environment variables

Required:

```text
DATABASE_URL=
SESSION_SECRET=
APP_URL=https://YOUR-EXACT-PRODUCTION-DOMAIN
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
OPENROUTER_API_KEY=
VELTA_PRIVATE_BETA_EMAILS=operator@example.com,tester@example.com
VELTA_OPERATOR_EMAILS=operator@example.com
VELTA_KILL_SWITCH=1
```

Start with `VELTA_KILL_SWITCH=1`. Set it to `0` only after sign-in, database
migration and a tiny operator test-credit grant have been checked.

Optional:

```text
VELTA_ALLOWED_MODELS=mistralai/mistral-small-3.2-24b-instruct,openai/gpt-4o-mini,openai/gpt-4.1,openai/gpt-4o,anthropic/claude-sonnet-4.5
TIER_FAST=mistralai/mistral-small-3.2-24b-instruct,openai/gpt-4o-mini
TIER_MID=openai/gpt-4.1,openai/gpt-4o
TIER_TOP=anthropic/claude-sonnet-4.5,openai/gpt-4.1
VELTA_KEY_RATE_PER_MINUTE=20
VELTA_USER_RATE_PER_MINUTE=60
```

If `VELTA_ALLOWED_MODELS` is set, every tier model you want usable must also
be in that allowlist. Do not add Stripe, treasury, wallet or USDC variables;
those features are intentionally hard-disabled.

HEY Research Lab builder facts (tool `velta_hey_builder`). Works without a
key; a free key from heyresearch.xyz makes Velta a counted HEY partner.
Calls send `x-hey-integration: velta`. Server-side only, never shown:

```text
HEY_API_KEY=hey_...
```

$VELTA holder tier (off unless both of the first two are set):

```text
VELTA_HOLDER_TIER=1
VELTA_HOLDER_MIN=1000          # whole $VELTA tokens a linked wallet must hold
VELTA_HOLDER_DAILY=30          # free requests per day for holders (11-50)
VELTA_HOLDER_HOLD_HOURS=24     # how long the balance must be held first
VELTA_HOLDER_RECHECK_HOURS=6   # how often the balance is re-read
VELTA_HOLDER_POOL_USD=1        # optional: model credits per UTC day, split equally between holders
VELTA_HOLDER_RESERVE_USD=1     # optional: paid-model reserve for holders once the general pool is used up
```

Linking is a signature only (no transaction, no gas); Velta reads the
balance of the official contract and moves nothing. One wallet per account.
If the balance cannot be read, the account gets the normal free limit. The
holder limit cannot exceed the shared free-model pool of 50 requests a day.

With `VELTA_HOLDER_POOL_USD` set (and paid models on), holders also get a
daily claim: the pool is split equally between the accounts on the day's
holder list, which is fixed at the first claim of the UTC day. Each claim
re-reads the balance first and credits the share once (`POST
/api/holder/pool`). The credits pay for model calls only: no cash value, no
withdrawal, not a share of revenue. Unclaimed shares are not rolled over.

## Tool directory

```text
VELTA_DIRECTORY=1              # off unless set
```

Any signed-in account can list up to 5 HTTP tools (`POST /api/directory`);
listings go live immediately. Callers use a Velta key (or a session) on
`POST /api/directory/<slug>/call`, or the MCP account tools
`velta_directory_search` and `velta_directory_call`. Velta POSTs the
arguments once to the listed https endpoint (public addresses only, checked
and pinned on every call, no redirects, 10 s, 256 KiB, no caller identity)
and writes a zero-cost receipt (`model = tool:<slug>`) whose hash commits to
the request and response bytes, so the hourly seal covers it. Three reports
from different accounts hide a listing; the operator hides or restores one
with `POST /api/operator/directory`. No money moves: `lib/marketplace.js`
(paid listings) stays hard-disabled.

## ERC-8004 (Velta's agent identity)

The official ERC-8004 registries are on Robinhood Chain (4663):
Identity Registry `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`,
Reputation Registry `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`.

1. Register once from the wallet that should own Velta's identity (an
   ERC-721): call `register(string agentURI)` on the Identity Registry with
   `https://www.usevelta.xyz/.well-known/agent-registration.json`.
   `node -e "import('./lib/agent-registry.js').then(m=>console.log(m.registerCalldata()))"`
   prints the calldata to check before signing. Use a cold wallet or the
   Safe, never the seal or operator hot key: whoever holds the token can
   move Velta's identity.
2. Read the new agent id (the ERC-721 token id) from the transaction and set
   `VELTA_ERC8004_AGENT_ID` in Vercel. The registration file then lists the
   registration, and daily statements start on the next seal pass.
3. Statements are sent by the seal wallet to itself (no approval on the
   identity token is given or needed). Format: `lib/statement-format.js`.

## Operator steps

1. **Neon:** create a new Neon project and database for this beta. Copy the
   pooled Postgres connection string into `DATABASE_URL` in Vercel. Do not
   share it in messages. Tables and Postgres functions are created automatically
   on the first database request.
2. **Session secret:** generate a random secret of at least 32 bytes and put
   it directly in `SESSION_SECRET`. Do not reuse another project secret.
3. **Google OAuth:** in Google Cloud, configure the OAuth consent screen and
   create a Web application OAuth client. Add the exact production origin as
   an authorized JavaScript origin and this exact redirect URI:
   `https://YOUR-EXACT-PRODUCTION-DOMAIN/api/auth/callback`.
   Put the client ID and secret in `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET`. `APP_URL` must be that same origin, with no path.
4. **Operator:** put your own Google email in `VELTA_OPERATOR_EMAILS`.
   Public sign-up is open for the free tier; no invite list is required.
5. **OpenRouter:** create a dedicated OpenRouter API key, fund the OpenRouter
   account with a deliberately small amount, and set the lowest practical
   key credit limit offered by OpenRouter. Put it only in
   `OPENROUTER_API_KEY`. This key pays the provider; Velta test credits do not
   fund it.
6. Deploy only after reviewing this package. Keep the kill switch on, sign in
   as the operator, create a Velta key and make a free-tier call, then set
   `VELTA_KILL_SWITCH=0` and redeploy or restart as Vercel requires.
7. Make one tiny named-model call and verify the receipt, actual charge,
   returned excess, rate limit and kill switch before opening it to anyone else.

## Local checks

```bash
npm test
npm run build
```

Tests use a mock serialized DB and mock upstream. They do not prove a live
Neon migration, Google OAuth configuration, OpenRouter funding or deployment.

## License

The plugins and packages in `packages/` are MIT-licensed; each package
carries its own `LICENSE` file. That license covers those packages only.
The site, the API and the rest of this repository are not MIT-licensed
and no license is granted for them here: the source is public to read,
not to reuse.

## Publishing the packages (plugins)

Packages live in `packages/` (SDK, ElizaOS plugin, Virtuals GAME worker,
Claude Code plugin), version 0.3.2. The plugins are MIT-licensed. The SDK, ElizaOS and
Virtuals GAME packages go to npm as `velta-sdk`, `velta-elizaos-plugin` and
`velta-virtuals-game`; all four are also tarballs on Velta's own site
(`/plugins`, with SHA-256 manifest). Velta charges no fee and adds no
markup — not now, not later — including in these packages. Top-ups, money
balance and payments are not live and no money is accepted; see
`LEGAL_OPERATOR.md` for the gates before that could change.

The three npm names returned 404 from the registry on 2026-12-20, i.e. they
looked unregistered; that reserves nothing, so `npm view <name> version`
again at publish time. Every `package.json` carries the real `repository`
(github.com/useveltaxyz/velta, with its `directory`).

Exact manual steps for the operator (no step needs payment; npm public
packages and GitHub public repos are free):

1. Confirm the MIT license and the `Velta` copyright-holder line in each
   `packages/*/LICENSE`.
2. Create an npm account at npmjs.com (or use an existing one), enable 2FA,
   then on this machine run `npm login` yourself — credentials never go in
   chat. Verify with `npm whoami`.
3. Re-check name availability: `npm view velta-sdk version` (404 = still
   free). If a name is taken, pick a scoped name (e.g. `@<your-scope>/velta-sdk`)
   and update `name` + README install lines before publishing.
4. Optional but recommended: create the public GitHub repo, push `packages/`,
   add the real `repository` field to each `package.json`
   (`{"type":"git","url":"git+https://github.com/<owner>/<repo>.git","directory":"packages/sdk"}` etc.),
   and rebuild the site tarballs (step 6) so the shipped metadata matches.
5. Publish each package (tests run automatically via `prepublishOnly`):

   ```sh
   cd packages/sdk && npm publish --dry-run && npm publish --access public
   cd ../elizaos-plugin && npm publish --dry-run && npm publish --access public
   cd ../virtuals-game && npm publish --dry-run && npm publish --access public
   ```

6. Rebuild the site tarballs and manifest, then deploy:
   `node packages/build-tarballs.mjs` (writes `public/plugins/`, drops
   tarballs from older versions), verify `/plugins` and
   `/plugins/manifest.json` on the real domain, and update the "not on npm
   yet" lines in `packages/*/README.md`, `packages/README.md` and
   `app/plugins/page.jsx` in the same pass.
7. Claude Code plugin directory submission additionally needs an icon and a
   finished, declared privacy policy URL (the MIT LICENSE is already in the
   tarball; `/privacy` is still a draft). Until then it stays a direct
   tarball download plus `claude mcp add`.

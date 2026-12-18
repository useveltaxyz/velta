# Paid models + web search (gaps 4–5, 2026-12-17)

Velta fee is **0 forever**. No OpenRouter credits were bought (the operator
rejected buying credits); the upstream key is free-only. Nothing here
enables a paid call. Deployed 2026-12-17 (velta-lc4k15v4i-1up2) with
every flag off: live `/api/status` paidModelsEnabled/webSearchEnabled
false, `POST /api/search` 503 search_disabled, fee 0.

## Gap 4 — paid models: routing + pricing ready, honestly unavailable

- Aliases: `velta/auto` (fast/mid/top by request), `velta/auto:cheap`
  (fast), `velta/auto:top` (top). Default tiers in `lib/policy.js`
  (`DEFAULT_TIERS`, overridable via `TIER_FAST/MID/TOP` +
  `VELTA_ALLOWED_MODELS`): fast = mistral-small-3.2-24b, gpt-4o-mini;
  mid = gpt-4.1, gpt-4o; top = claude-sonnet-4.5, gpt-4.1. All five
  verified present with pricing in the live OpenRouter list 2026-12-17
  (e.g. gpt-4o-mini $0.15/$0.60 per 1M, claude-sonnet-4.5 $3/$15 per 1M).
- Pricing source: live `GET https://openrouter.ai/api/v1/models`
  (`pricing.prompt/completion/request`, USD per token), fetched in
  `lib/core.js getCatalog()`, cached 10 min, sanitized fail-closed
  (missing/negative/sentinel pricing = not listed, not callable). No
  price is hardcoded. `GET /api/v1/models` is the pricing table: alias
  rows show tier routing, model rows show per-token + per-1M upstream
  price, `velta_fee: 0`, `pricing_source`, plus caps and
  `paid_models_enabled`.
- Exact pass-through: reservation holds worst-case (most expensive
  possible fallback × conservative input bound × 1.25 buffer + 1000
  micro); settlement charges exact upstream `usage.cost` (authoritative,
  includes cache pricing), else recomputes tokens × catalog per-token
  price; rounded up to the nearest micro-credit (≤ $0.000001 dust);
  fee identically 0; remainder refunded. Missing usage keeps the hold.
- Caps: `VELTA_MAX_REQUEST_USD` default $2 (ceiling $100),
  `VELTA_ACCOUNT_DAILY_CAP_USD` default $5/UTC day (ceiling $1000),
  enforced in `velta_reserve` under row lock; invalid/0/blank env falls
  back to the default, never unlimited. Key/agent caps sit under these.
- Honest failure while unfunded:
  - Named paid model → `503 paid_models_unavailable` before any
    reservation/upstream call ("upstream not funded… nothing was
    charged… use velta/auto, a :free model, or BYOK"). No silent
    downgrade to a free model.
  - Upstream 402 / insufficient credits (if flags were ever set without
    funding) → hold refunded in full, `503 upstream_unfunded`, no charge.
    Same mapping on the streaming path.
- Enabling paid later needs BOTH `VELTA_PAID_MODELS=1` and
  `VELTA_UPSTREAM_FUNDED=1` (operator asserting purchased credits exist)
  plus a funded key. One flag alone never spends.

## Gap 5 — web search: provider abstraction, default OFF

Live probes from the VM 2026-12-17 (one request each, honest
`VeltaSearch/0.1` user-agent, no evasion):

| Provider | Result | Verdict |
|---|---|---|
| DuckDuckGo Lite | 200, 10 results from VM; **403 from production egress** same day | Keyless best-effort, not an official API; automated SERP use is a grey area (lite host robots.txt allows `/`, DDG still blocks bots). Default OFF pending deploy verification. |
| DuckDuckGo Instant Answer | 200, empty abstract for general query | Official/keyless but not general web search. Not used. |
| Mojeek | 403 automated queries | Not usable. |
| Ecosia | socket error | Not usable. |
| Marginalia | 302, no results | Not usable. |
| Bing RSS | answered in earlier probes | Copyright notice restricts to personal non-commercial RSS aggregation. Not used. |
| SearXNG public instances | not probed | Other people's infrastructure, not a free API for third parties, JSON usually disabled. Not used. |
| Tavily | 401 without key | Free tier 1,000 credits/month, no card (vendor pricing, checked Dec 2026). Reliable path; needs operator signup/key. |
| Brave | 422 without key | $5 monthly credit, card required. Needs operator signup/key. |

Implementation (`lib/tools-web.js`, `lib/policy.js webSearchConfig`):

- `POST /api/search` is **off by default**: `503 search_disabled`, no
  provider request made. Enable with `VELTA_WEB_SEARCH=1` +
  `VELTA_WEB_SEARCH_PROVIDER=ddg-lite|tavily|brave`
  (`TAVILY_API_KEY` / `BRAVE_SEARCH_API_KEY` server-side only, never
  echoed in results or errors).
- One request, no retry, 429 is a stop; block/empty/error page =
  `502 search_unavailable`, never invented or empty-looking results
  (a genuine keyed-API empty list, or DDG "No results.", returns `[]`).
- Verified live through the real code path from the VM 2026-12-17:
  default env → `503 search_disabled`; `VELTA_WEB_SEARCH=1` ddg-lite →
  3 real results. Production egress is the unproven part — that is why
  the flag stays off until a deploy check from production, or the operator
  supplies a Tavily key (free, no card; signup is his manual step).
- MCP tools still have no search tool; `/api/tools`, `/api/docs` and
  `/api/status` (`features.web_search`, synced 2026-12-17 integration)
  report the env-truthful status: false while the flag is off.

## Tests

`tests/paid-search-gaps.test.js` (6) + updated `tests/core-gaps.test.js`:
paid gate matrix, pricing table pass-through, caps fail-closed,
upstream-402 refund (stream + non-stream), search default-off with zero
provider calls, Tavily/Brave parsing with key non-echo, 403/429 honest
failure. Upstream is always mocked in tests; no paid call, no credit bought.

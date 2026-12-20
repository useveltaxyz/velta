// Status logic for /status and GET /api/status.
//
// Honesty rules, in code:
// - A surface is only "responding" after this browser actually called it and
//   the response had the shape the endpoint promises. Nothing is green by
//   default, and there is no uptime history anywhere here: Velta does not
//   record one, so this page never invents a percentage.
// - A rate limit (429) is "unknown", not "down": the check was refused, so
//   it proves nothing about the endpoint either way.
// - A stale model catalog is "degraded", not "responding".
// - Things that do not exist yet (money balance, payments, vault, vCREDIT,
//   on-chain records) are reported from the booleans the server sends, and
//   if the server did not answer, they are "unknown" rather than guessed.
// - Model completions are never called from the status page: that would
//   spend account quota. The page only reports server flags.

/**
 * The /api/status payload. Every pre-existing top-level field from
 * lib/policy.js configStatus() is kept exactly as it was (the landing page
 * and the console read them); the only addition is `features`, booleans
 * only, no values or secrets.
 *
 * Velta is free to use: Velta pays for every call, no money is accepted
 * and Velta takes no fee.
 * vault/vault_deployed are true as deployed; vault_topups_open, billing,
 * x402 and web_search derive from server config (env AND wiring) and stay
 * false until both exist — topupsEnabled is hard-false in configStatus and
 * webSearchEnabled requires the env flag plus a configured provider, so
 * neither can be opened by this payload alone. vCREDIT does not exist.
 * onchain_records stays false: one operator test record is not a public
 * records feature.
 */
export function buildStatusPayload(config) {
  return {
    ...config,
    features: {
      byok_chat_and_api: false,
      read_only_tools_and_mcp: true,
      accounts: config.signInReady === true,
      custodial_completions: config.completionsEnabled === true,
      velta_money_balance_and_payments: config.paymentsEnabled === true,
      vault: true,
      vault_deployed: true,
      vault_topups_open: config.topupsEnabled === true,
      vault_billing: config.billingEnabled === true,
      x402: config.x402Enabled === true,
      vcredit: false,
      onchain_records: false,
      streaming: config.streamingEnabled === true,
      web_search: config.webSearchEnabled === true,
      holder_tier: config.holderTierEnabled === true,
      paid_models: config.paidModelsEnabled === true,
      tool_directory: config.directoryEnabled === true,
    },
  };
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (n, word) => `${n.toLocaleString('en-US')} ${word}`;

// Each check: what to call, and how to tell a real answer from a 200 that
// says nothing. `read` returns { detail, degraded } or null for a response
// whose shape is not what the endpoint promises.
export const CHECKS = [
  {
    id: 'status',
    name: 'Status API',
    endpoint: 'GET /api/status',
    path: '/api/status',
    read: (j) => (isObj(j) && typeof j.paymentsEnabled === 'boolean'
      ? { detail: `payments ${j.paymentsEnabled ? 'enabled' : 'off'} · kill switch ${j.killSwitch ? 'on' : 'off'}` }
      : null),
  },
  {
    id: 'catalog',
    name: 'Model catalog',
    endpoint: 'GET /api/models/catalog',
    path: '/api/models/catalog?limit=1',
    read: (j) => (isObj(j) && Number.isInteger(j.catalog_models) && Array.isArray(j.data)
      ? {
        degraded: j.stale === true,
        detail: j.stale
          ? `${count(j.catalog_models, 'models')}, but this is the last good copy (stale) — the upstream list could not be refreshed`
          : `${count(j.catalog_models, 'models')} with valid text pricing, from the OpenRouter public list`,
      }
      : null),
  },
  {
    id: 'models',
    name: 'Free-tier model list',
    endpoint: 'GET /api/v1/models',
    path: '/api/v1/models',
    read: (j) => (isObj(j) && Array.isArray(j.data) && j.data.some((m) => m?.id === 'velta/auto')
      ? {
        degraded: j.catalog_stale === true,
        detail: j.catalog_stale
          ? `${count(j.data.length, 'entries')} including velta/auto, from a stale catalog copy`
          : `${count(j.data.length, 'entries')} including the velta/auto aliases, upstream prices, no Velta markup`,
      }
      : null),
  },
  {
    id: 'route-preview',
    name: 'Route preview',
    endpoint: 'POST /api/route/preview',
    path: '/api/route/preview',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Status check: which model would this route to?', mode: 'auto', max_tokens: 128 }),
    },
    read: (j) => (isObj(j) && typeof j.pick?.id === 'string' && j.stored === false
      ? {
        degraded: j.catalog_stale === true,
        detail: `Picked ${j.pick.id} for the test prompt, no model called, nothing stored${j.catalog_stale ? ' (stale catalog)' : ''}`,
      }
      : null),
  },
  {
    id: 'tools',
    name: 'Read-only tools',
    endpoint: 'GET /api/tools',
    path: '/api/tools',
    read: (j) => (isObj(j) && Array.isArray(j.tools) && j.tools.length > 0
      ? { detail: `${count(j.tools.length, 'read-only tools')} listed. This lists them; it does not call a chain or fetch a page.` }
      : null),
  },
  {
    id: 'mcp',
    name: 'MCP server',
    endpoint: 'POST /api/mcp',
    path: '/api/mcp',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    },
    read: (j) => (isObj(j) && Array.isArray(j.result?.tools) && j.result.tools.length > 0
      ? { detail: `tools/list answered with ${count(j.result.tools.length, 'tools')} over JSON-RPC` }
      : null),
  },
  {
    id: 'docs',
    name: 'API docs JSON',
    endpoint: 'GET /api/docs',
    path: '/api/docs',
    read: (j) => (isObj(j) && Array.isArray(j.endpoints) && j.endpoints.length > 0
      ? { detail: `${count(j.endpoints.length, 'endpoints')} documented, same source as the docs page` }
      : null),
  },
];

export const STATE_LABEL = {
  checking: 'checking…',
  responding: 'responding',
  degraded: 'degraded',
  down: 'not responding',
  unknown: 'unknown',
  enabled: 'enabled, not called here',
  not_live: 'not live',
};

/** One check, with the answer taken as it is. Never throws. */
export async function runCheck(check, { fetchFn = fetch, now = () => Date.now(), timeoutMs = 20000 } = {}) {
  const base = { id: check.id, name: check.name, endpoint: check.endpoint };
  const started = now();
  let r;
  try {
    r = await fetchFn(check.path, { cache: 'no-store', ...check.init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return { ...base, state: 'down', ms: now() - started, http: null, detail: 'No response reached this browser (network error or timeout).' };
  }
  const ms = now() - started;
  if (r.status === 429) {
    return { ...base, state: 'unknown', ms, http: 429, detail: 'Rate-limited (HTTP 429), so this check proves nothing. Wait a minute and run it again.' };
  }
  if (!r.ok) {
    return { ...base, state: 'down', ms, http: r.status, detail: `Answered HTTP ${r.status}. That is the whole result — no fallback number is shown in its place.` };
  }
  let j = null;
  try { j = await r.json(); } catch { /* handled as a bad shape below */ }
  const read = j === null ? null : check.read(j);
  if (!read) {
    return { ...base, state: 'degraded', ms, http: r.status, detail: `Answered HTTP ${r.status}, but not with the shape this endpoint promises.` };
  }
  return { ...base, state: read.degraded ? 'degraded' : 'responding', ms, http: r.status, detail: read.detail, payload: j };
}

/** Every check at once; each endpoint has its own rate-limit bucket. */
export async function runChecks(deps = {}) {
  return Promise.all(CHECKS.map((c) => runCheck(c, deps)));
}

/**
 * The parts a browser check cannot prove, taken from the server's own
 * booleans. No payload (the status API did not answer) means unknown across
 * the board — this page does not fill the gap from memory.
 */
export function componentStates(status) {
  // Detail text follows the server booleans too: a row the server reports
  // enabled must not keep describing itself as refused/not offered.
  const f0 = isObj(status) && isObj(status.features) ? status.features : {};
  const pool = isObj(status) && Number(status.sponsoredPoolUsdPerDay) > 0 ? Number(status.sponsoredPoolUsdPerDay) : 0;
  const holderPool = isObj(status) && Number(status.holderPoolUsdPerDay) > 0 ? Number(status.holderPoolUsdPerDay) : 0;
  const holderReserve = isObj(status) && Number(status.holderReserveUsdPerDay) > 0 ? Number(status.holderReserveUsdPerDay) : 0;
  const provider = typeof status?.webSearchProvider === 'string' && status.webSearchProvider
    ? status.webSearchProvider : 'the configured provider';
  const streamingDetail = f0.streaming === true
    ? 'Enabled server-side for Velta-key completions. This page does not call a model, so it reports the server flag only.'
    : 'Requests with stream other than false are refused.';
  const searchDetail = f0.web_search === true
    ? `Enabled server-side at POST /api/search via ${provider}. It is not an MCP tool, and this page does not run a search to prove it. Results are untrusted third-party data.`
    : 'Not offered: web search is off by default (POST /api/search returns 503 search_disabled) pending deploy verification or an operator Tavily/Brave key. The web tool fetches one public page you name; it does not search.';
  const rows = [
    ['accounts', 'Velta account and login — the main product', 'Live and public: any Google account can sign in, create a Velta key and use the free tier.'],
    ['payments', 'Velta balance, top-ups and payments', 'None, by design: Velta is free to use and pays for every call within daily limits. No card, USDC or any other payment path, no balance to fund or withdraw, and no money being accepted. Velta takes no fee and adds no markup; the fee constant in code is 0.'],
    ['custodial', 'Velta-key completions, agent limits and receipts', 'Public model calls with a Velta key, agent budgets, caps, reservations and receipts. Velta takes no fee. Free models: 10 free requests per account per UTC day inside shared limits of 20 requests a minute and 50 a day, behind an operator kill switch.'],
    ['vault', 'Vault', 'Velta does not take deposits or payments: the vault is not used for user funds, no money is accepted, and Velta takes no fee. The Velta vault 0x824BeB7D1B6690Ea1b8362b085D29C0B66D59248 on Robinhood Chain, deployed 2026-12-17 with per-user cap and expiring holds; it is not used for user funds, and the balance is read-only on /vault.'],
    ['vcredit', 'vCREDIT', 'No vCREDIT token exists. The only official Velta token is $VELTA (0xB37C1b649Cc8898bcEF2DfC5172F7b36fA1D6504); it is not a credit and cannot pay for calls. If a vCREDIT token is trading somewhere, Velta did not issue it.'],
    ['onchain', 'On-chain records and receipts', 'Velta does not take deposits or payments: the vault is not used for user funds, no money is accepted, and Velta takes no fee. Billing is fail-closed, so no public call records are being written.'],
    ['streaming', 'Streaming completions', streamingDetail],
    ['search', 'Web search', searchDetail],
    ['paid', 'Paid models', f0.paid_models === true
      ? (pool > 0
        ? `On. Any signed-in account can call paid models from a shared pool Velta funds: up to $${pool} of model cost per UTC day across all accounts, first come first served. When it runs out, free models keep working; it resets at 00:00 UTC. Pool credits have no cash value, cannot be withdrawn, and calls charge exact upstream cost with no fee.`
        : 'On for accounts with operator-issued test credits. Calls charge exact upstream cost with no fee.')
      : 'Built and switched off until the upstream model account is funded. Named paid models answer 503 and nothing is charged.'],
    ['holder', '$VELTA holder tier', f0.holder_tier === true
      ? 'Holding $VELTA in a linked wallet raises the daily free-request limit after a holding period. Linking is a signature only: no transaction, no gas, nothing moved; Velta only reads the balance.' + (holderPool > 0 ? ` Holders can also claim an equal share of $${holderPool} of model credits a day, funded by Velta: no cash value, not a share of revenue.` : '') + (holderReserve > 0 ? ` When the general paid-model pool is used up for the day, holders keep calling paid models from a $${holderReserve} holder reserve.` : '')
      : 'Built and switched off. When it is on, holding $VELTA in a linked wallet raises the daily free-request limit. Read-only: no transaction, nothing moved.'],
    ['directory', 'Tool directory', f0.tool_directory === true
      ? 'On. Any signed-in developer can list an HTTP tool on /directory and any Velta key can call it through Velta; every call gets a zero-cost receipt sealed with the rest. Listings are not reviewed before they go live: results are untrusted data. Free to list and free to call; no payments exist in the directory.'
      : 'Built and switched off. When it is on, developers list HTTP tools on /directory and agents call them through Velta for free, with a sealed receipt per call. No payments.'],
  ];
  if (!isObj(status) || !isObj(status.features)) {
    return rows.map(([id, name, detail]) => ({
      id, name, state: 'unknown',
      detail: `${detail} The status API did not answer just now, so even this is unconfirmed.`,
    }));
  }
  const f = status.features;
  const on = {
    accounts: f.accounts,
    custodial: f.custodial_completions,
    payments: f.velta_money_balance_and_payments,
    vault: f.vault,
    vcredit: f.vcredit,
    onchain: f.onchain_records,
    streaming: f.streaming,
    search: f.web_search,
    holder: f.holder_tier,
    paid: f.paid_models,
    directory: f.tool_directory,
  };
  return rows.map(([id, name, detail]) => {
    if (typeof on[id] !== 'boolean') return { id, name, state: 'unknown', detail };
    // Enabled is as far as this page can honestly go: it called none of
    // these, so none of them gets the "responding" label the checks earn.
    return { id, name, state: on[id] ? 'enabled' : 'not_live', detail };
  });
}

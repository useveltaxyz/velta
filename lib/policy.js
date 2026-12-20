import { holderPoolConfig, holderReserveConfig } from './holder-pool.js';
import crypto from 'node:crypto';

// Velta takes no fee and adds no markup, ever .
export const FEE = 0;
// Audit-prep gates (2026-12-17): PUBLIC vault billing has no broadcast
// signer wired and PUBLIC x402 has no settlement wired, so both report
// disabled no matter what env says. Operator test mode (gap 2/3/8,
// lib/vault-billing.js) wires preCharge/settle/refund through a
// staticCall simulator + durable journal for the operator test wallet
// only; it reports separately as billingTestMode/x402TestMode and never
// flips these constants. Broadcast/public wiring is a separate, audited
// decision that changes these constants in code, in the open.
export const VAULT_SIGNING_WIRED = false;
export const X402_SETTLEMENT_WIRED = false;
export const VAULT_OPERATOR_ADDRESS = '0xe781ce8577fccE85092C8F324FC071E0d169Fcb6'.toLowerCase();
// The one deployed VeltaVault (Robinhood Chain 4663). Billing/x402 config
// only counts as configured when it names exactly this contract.
export const DEPLOYED_VAULT_ADDRESS = '0x824beb7d1b6690ea1b8362b085d29c0b66d59248';
export const MAX_REQUEST_BYTES = 64 * 1024;
export const MAX_OUTPUT_TOKENS = 4096;
export const DEFAULT_OUTPUT_TOKENS = 512;
export const RESERVATION_BUFFER = 1.25;
export const ALIASES = ['velta/auto', 'velta/auto:cheap', 'velta/auto:top'];

export const DEFAULT_TIERS = {
  fast: ['mistralai/mistral-small-3.2-24b-instruct', 'openai/gpt-4o-mini'],
  mid: ['openai/gpt-4.1', 'openai/gpt-4o'],
  top: ['anthropic/claude-sonnet-4.5', 'openai/gpt-4.1'],
};

export function policyErr(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

const split = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
export function tiersFromEnv(env = process.env) {
  return {
    fast: split(env.TIER_FAST).length ? split(env.TIER_FAST) : DEFAULT_TIERS.fast,
    mid: split(env.TIER_MID).length ? split(env.TIER_MID) : DEFAULT_TIERS.mid,
    top: split(env.TIER_TOP).length ? split(env.TIER_TOP) : DEFAULT_TIERS.top,
  };
}
export function allowedModels(env = process.env, tiers = tiersFromEnv(env)) {
  const configured = split(env.VELTA_ALLOWED_MODELS);
  // "*" = every OpenRouter model with complete, valid text pricing (400+).
  // It only widens what paid mode may route to; paid calls still need
  // VELTA_PAID_MODELS=1 and VELTA_UPSTREAM_FUNDED=1, and every cap applies.
  if (configured.includes('*')) return ['*'];
  const base = configured.length ? configured : Object.values(tiers).flat();
  // Tier fallbacks are only usable when they are also explicitly in the
  // configured allowlist. This prevents an env tier change from silently
  // widening the free tier.
  return [...new Set(base)].filter((id) => /^[A-Za-z0-9._~:/-]+$/.test(id) && !id.startsWith('velta/'));
}

export function emailList(value) {
  return new Set(split(value).map((x) => x.toLowerCase()));
}
export function isListedEmail(email, value) {
  return !!email && emailList(value).has(String(email).trim().toLowerCase());
}

const ALLOWED_FIELDS = new Set(['model', 'messages', 'max_tokens', 'temperature', 'top_p', 'stop', 'seed', 'stream']);
const ROLES = new Set(['system', 'user', 'assistant']);

export function validateCompletion(body, { allowed, tiers }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw policyErr(400, 'invalid_request', 'JSON object required');
  for (const k of Object.keys(body)) {
    if (!ALLOWED_FIELDS.has(k)) throw policyErr(400, 'unsupported_field', `Field ${k} is not supported`);
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') throw policyErr(400, 'invalid_request', 'stream must be a boolean');
  const model = body.model === undefined ? 'velta/auto' : body.model;
  if (typeof model !== 'string' || (!ALIASES.includes(model) && !allowed.includes(model))) {
    throw policyErr(400, 'model_not_allowed', 'Model is not in the current allowlist');
  }
  if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 50) {
    throw policyErr(400, 'invalid_request', 'messages must contain 1 to 50 items');
  }
  const messages = body.messages.map((m) => {
    if (!m || typeof m !== 'object' || Array.isArray(m) || Object.keys(m).some((k) => !['role', 'content'].includes(k))) {
      throw policyErr(400, 'invalid_request', 'Each message may contain only role and content');
    }
    if (!ROLES.has(m.role) || typeof m.content !== 'string' || !m.content.length || m.content.length > 20000) {
      throw policyErr(400, 'invalid_request', 'Text messages only, up to 20,000 characters each');
    }
    return { role: m.role, content: m.content };
  });
  const maxTokens = body.max_tokens === undefined ? DEFAULT_OUTPUT_TOKENS : body.max_tokens;
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_OUTPUT_TOKENS) {
    throw policyErr(400, 'invalid_request', `max_tokens must be an integer from 1 to ${MAX_OUTPUT_TOKENS}`);
  }
  const out = { model, messages, max_tokens: maxTokens, stream: body.stream === true };
  if (body.temperature !== undefined) {
    if (typeof body.temperature !== 'number' || !Number.isFinite(body.temperature) || body.temperature < 0 || body.temperature > 2) throw policyErr(400, 'invalid_request', 'temperature must be from 0 to 2');
    out.temperature = body.temperature;
  }
  if (body.top_p !== undefined) {
    if (typeof body.top_p !== 'number' || !Number.isFinite(body.top_p) || body.top_p <= 0 || body.top_p > 1) throw policyErr(400, 'invalid_request', 'top_p must be above 0 and at most 1');
    out.top_p = body.top_p;
  }
  if (body.seed !== undefined) {
    if (!Number.isSafeInteger(body.seed)) throw policyErr(400, 'invalid_request', 'seed must be an integer');
    out.seed = body.seed;
  }
  if (body.stop !== undefined) {
    const stop = typeof body.stop === 'string' ? [body.stop] : body.stop;
    if (!Array.isArray(stop) || stop.length > 4 || stop.some((s) => typeof s !== 'string' || !s.length || s.length > 100)) throw policyErr(400, 'invalid_request', 'stop must be a short string or up to 4 short strings');
    out.stop = stop;
  }
  // Resolve aliases here so callers can price every possible fallback.
  let tier = 'named', why = 'named model', models = [model];
  if (ALIASES.includes(model)) {
    [tier, why] = pickTier(messages, model);
    models = (tiers[tier] || []).filter((id) => allowed.includes(id));
    if (!models.length) throw policyErr(503, 'model_not_configured', 'No allowlisted model is configured for this tier');
  }
  return { request: out, model, models, tier, why };
}

export function pickTier(messages, model) {
  const text = messages.map((m) => m.content).join('\n');
  if (model === 'velta/auto:cheap') return ['fast', 'cheap mode'];
  if (model === 'velta/auto:top') return ['top', 'top mode'];
  const code = /```|\bcode\b|bug|fix|function|typescript|javascript|python|error|sql|regex|stack trace/i.test(text);
  const hard = /reason|prove|race condition|architect|plan|trade-?off|risk|analy[sz]e|compare|strategy/i.test(text) || text.length > 6000;
  return hard && code ? ['top', 'hard reasoning on code'] : hard ? ['mid', 'needs planning'] : code ? ['mid', 'code in the request'] : ['fast', 'simple request'];
}

function price(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < 1 ? n : null; // USD per token; rejects -1 sentinels and nonsense
}

export function sanitizeCatalog(data, allowed) {
  const allow = new Set(allowed);
  const all = allow.has('*');
  const out = [];
  for (const m of Array.isArray(data) ? data : []) {
    if (!m || typeof m.id !== 'string' || (!all && !allow.has(m.id))) continue;
    if (all) {
      const outputs = m.architecture?.output_modalities;
      if (m.id.length > 160 || !/^[A-Za-z0-9._~:/-]+$/.test(m.id) || m.id.startsWith('velta/')
        || (Array.isArray(outputs) && outputs.length && !outputs.includes('text'))) continue;
    }
    const prompt = price(m.pricing?.prompt);
    const completion = price(m.pricing?.completion);
    const request = m.pricing?.request === undefined ? 0 : price(m.pricing.request);
    // Fail closed: a model without complete, non-negative text pricing is
    // neither listed nor callable. Image/web/tool pricing is irrelevant
    // because those request fields are rejected.
    if (prompt === null || completion === null || request === null || (prompt === 0 && completion === 0)) continue;
    out.push({
      id: m.id,
      name: typeof m.name === 'string' ? m.name.slice(0, 160) : m.id,
      context_length: Number.isSafeInteger(m.context_length) && m.context_length > 0 ? m.context_length : null,
      pricing: { prompt, completion, request },
    });
  }
  return out;
}

// Free-only is the default: a server OpenRouter key can call only live
// :free catalog entries whose prompt, completion and request prices are
// all exactly $0. Paid models need BOTH operator opt-ins, deliberately
// separate so neither accident spends money: VELTA_PAID_MODELS=1 (routing
// intent) AND VELTA_UPSTREAM_FUNDED=1 (the operator asserting the upstream
// key actually holds purchased credits). The live upstream key is a $0
// free key and the operator declined buying credits, so neither flag is set live
// and paid calls stay off; adding a key or one flag alone never spends.
const flagOn = (v) => /^(1|true|yes|on)$/i.test(String(v || '').trim());
export const paidModelsEnabled = (env = process.env) =>
  flagOn(env.VELTA_PAID_MODELS) && flagOn(env.VELTA_UPSTREAM_FUNDED);
export const freeModelsOnly = (env = process.env) => !paidModelsEnabled(env);
// Streaming is implemented (reserve max, settle actual usage from the final
// SSE chunk, refund the remainder); VELTA_STREAMING=0 is the operator
// kill switch for just this surface.
export const streamingEnabled = (env = process.env) =>
  !/^(0|false|no|off)$/i.test(String(env.VELTA_STREAMING ?? '').trim());
export const FREE_LIMITS = { perMinute: 20, perDay: 50, perAccountPerDay: 10 };
const FREE_PREFERRED = {
  fast: ['google/gemma-4-26b-a4b-it:free', 'liquid/lfm-3-1.7b:free', 'z-ai/glm-5.3:free'],
  mid: ['z-ai/glm-5.3:free', 'google/gemma-4-31b-it:free'],
  top: ['z-ai/glm-5.3:free', 'nvidia/nemotron-3-ultra-550b-a55b:free'],
};
export function sanitizeFreeCatalog(data) {
  const out = [];
  for (const m of Array.isArray(data) ? data : []) {
    if (!m || typeof m.id !== 'string' || !m.id.endsWith(':free')) continue;
    if (!/^[A-Za-z0-9._~:/-]+$/.test(m.id)) continue;
    const inputs = m.architecture?.input_modalities, outputs = m.architecture?.output_modalities;
    if (Array.isArray(inputs) && !inputs.includes('text')) continue;
    if (Array.isArray(outputs) && !outputs.includes('text')) continue;
    const prompt = price(m.pricing?.prompt), completion = price(m.pricing?.completion);
    const request = m.pricing?.request === undefined ? 0 : price(m.pricing.request);
    if (prompt !== 0 || completion !== 0 || request !== 0) continue;
    out.push({ id: m.id, name: typeof m.name === 'string' ? m.name.slice(0, 160) : m.id,
      context_length: Number.isSafeInteger(m.context_length) && m.context_length > 0 ? m.context_length : null,
      pricing: { prompt: 0, completion: 0, request: 0 }, free: true });
  }
  return out;
}
export function freeTiers(catalog) {
  const ids = catalog.map((m) => m.id);
  const pick = (want) => { const x = want.filter((id) => ids.includes(id)); return x.length ? x : ids.slice(0, 3); };
  return { fast: pick(FREE_PREFERRED.fast), mid: pick(FREE_PREFERRED.mid), top: pick(FREE_PREFERRED.top) };
}

// Pricing source of truth: the live OpenRouter public model list
// (GET https://openrouter.ai/api/v1/models, pricing.prompt/completion/
// request in USD per token / per request), fetched and sanitized
// fail-closed in lib/core.js getCatalog(). No price is hardcoded here:
// a model whose live pricing is missing, negative or sentinel is neither
// listed nor callable. Settlement prefers upstream usage.cost (exact,
// includes any cache pricing); catalog per-token prices are the fallback
// recompute and the reservation ceiling.
export const PRICING_SOURCE = 'OpenRouter public model list (GET /api/v1/models), USD per token, fetched live and cached 10 minutes';

export function publicCatalog(catalog, { tiers = null, paidEnabled = false } = {}) {
  const per1m = (n) => +(n * 1e6 * (1 + FEE)).toFixed(6);
  const aliasTier = { 'velta/auto': 'auto (fast/mid/top by request)', 'velta/auto:cheap': 'fast', 'velta/auto:top': 'top' };
  return [
    ...ALIASES.map((id) => ({
      id, object: 'model', owned_by: 'velta', free_tier: !paidEnabled,
      routes_to_tier: aliasTier[id],
      ...(tiers ? { tier_models: tiers } : {}),
      pricing_source: PRICING_SOURCE, velta_fee: FEE,
    })),
    ...catalog.map((m) => ({
      id: m.id, object: 'model', owned_by: m.id.split('/')[0], name: m.name,
      context_length: m.context_length,
      free: m.pricing.prompt === 0 && m.pricing.completion === 0 && m.pricing.request === 0,
      pricing_source: PRICING_SOURCE,
      // Exact upstream pass-through: these are the provider's own prices.
      // velta_fee is 0 forever, so charged == upstream, never upstream+markup.
      pricing: {
        prompt_per_token: m.pricing.prompt, completion_per_token: m.pricing.completion,
        prompt_per_1m: per1m(m.pricing.prompt), completion_per_1m: per1m(m.pricing.completion),
        request: +(m.pricing.request * (1 + FEE)).toFixed(8),
        upstream_prompt_per_1m: +(m.pricing.prompt * 1e6).toFixed(6),
        upstream_completion_per_1m: +(m.pricing.completion * 1e6).toFixed(6),
        velta_fee_per_1m: 0, velta_fee: FEE,
      },
    })),
  ];
}

// A named paid model while the upstream is unfunded fails honestly and
// specifically, before any reservation or upstream call: never a vague
// "not in allowlist", never a silent downgrade to a free model, no charge.
// Aliases still route to verified $0 free models; unknown ids keep the
// plain model_not_allowed from validateCompletion.
export function assertPaidModelCallable(model, env = process.env, paidAllowlist = []) {
  if (typeof model !== 'string' || ALIASES.includes(model) || model.endsWith(':free')) return;
  if (!(paidAllowlist.includes(model) || paidAllowlist.includes('*')) || paidModelsEnabled(env)) return;
  throw policyErr(503, 'paid_models_unavailable',
    `Paid model ${model} is not available: the upstream OpenRouter account is not funded and paid models are disabled (VELTA_PAID_MODELS + VELTA_UPSTREAM_FUNDED are not both set). No call was made and nothing was charged. Use velta/auto or a :free model on the free tier, `);
}

// Upstream says it cannot pay for the call (OpenRouter 402 / insufficient
// credits): that is an operator funding state, not a user error. Surface
// it as upstream_unfunded with the hold refunded, never as a generic 502
// and never charged to the account.
export const isUpstreamUnfunded = (status, message) =>
  status === 402 || /insufficient (credits|balance|funds)|not enough credits|payment required|add credits/i.test(String(message || ''));
export const upstreamUnfundedErr = () => policyErr(503, 'upstream_unfunded',
  'The upstream model account has insufficient credits, so this paid call cannot run. The hold was refunded in full and nothing was charged. Free models are unaffected.');

// ---- Web search provider config -------------------------------------------
// Default OFF. DuckDuckGo Lite answered from the VM on 2026-12-17 but
// returned 403 from production egress the same day, and it is not an
// official API (no contract, automated use is a grey area even though
// lite.duckduckgo.com/robots.txt allows /). It therefore stays behind
// VELTA_WEB_SEARCH=1 pending deploy verification from production egress.
// Reliable free-tier path: Tavily (1,000 credits/month, no card, key
// required) or Brave ($5 monthly credit, card required, key required) —
// both need an operator signup, so no key exists yet and none is invented.
export const SEARCH_PROVIDERS = ['ddg-lite', 'tavily', 'brave'];
export function webSearchConfig(env = process.env) {
  const raw = String(env.VELTA_WEB_SEARCH_PROVIDER || 'ddg-lite').trim().toLowerCase();
  const provider = SEARCH_PROVIDERS.includes(raw) ? raw : null;
  const enabled = flagOn(env.VELTA_WEB_SEARCH);
  const hasKey = provider === 'tavily' ? !!String(env.TAVILY_API_KEY || '').trim()
    : provider === 'brave' ? !!String(env.BRAVE_SEARCH_API_KEY || '').trim() : true;
  const configured = !!provider && hasKey;
  return {
    enabled, provider, configured,
    available: enabled && configured,
    reason: !provider ? `Unknown VELTA_WEB_SEARCH_PROVIDER "${raw}"; expected one of ${SEARCH_PROVIDERS.join(', ')}.`
      : !enabled ? 'Web search is off by default (VELTA_WEB_SEARCH is not set). The keyless DuckDuckGo Lite provider answered from the VM but returned 403 from production egress on 2026-12-17 and is not an official API, so it stays off pending deploy verification. Tavily/Brave free tiers need an operator API key.'
      : !hasKey ? `Web search provider ${provider} is selected but its API key is not configured on the server.`
      : null,
  };
}

export function inputTokenUpperBound(messages) {
  // A UTF-8 byte count is a conservative ceiling for ordinary text tokens.
  // Add fixed chat-template/special-token overhead.
  return messages.reduce((n, m) => n + Buffer.byteLength(m.role, 'utf8') + Buffer.byteLength(m.content, 'utf8') + 64, 1024);
}

export function reservationMicro({ messages, maxTokens, models, catalog }) {
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const input = inputTokenUpperBound(messages);
  let worst = 0;
  for (const id of models) {
    const m = byId.get(id);
    if (!m) throw policyErr(503, 'pricing_unavailable', `Verified pricing is unavailable for ${id}`);
    if (m.context_length && input + maxTokens > m.context_length) {
      // Do not silently drop a fallback: the caller must shorten the request
      // or name a model whose context can hold the conservative bound.
      throw policyErr(400, 'context_too_large', 'Request exceeds the verified context bound for a possible model');
    }
    worst = Math.max(worst, input * m.pricing.prompt + maxTokens * m.pricing.completion + m.pricing.request);
  }
  if (worst === 0) return 0; // verified $0 free model: no hold, no fee, no fake spend
  return Math.max(1, Math.ceil(worst * (1 + FEE) * RESERVATION_BUFFER * 1e6) + 1000);
}

// Exact-cost pass-through accounting. Charged == upstream cost, rounded UP
// to the nearest micro-credit (the smallest ledger unit; sub-micro dust is
// the only rounding and it is at most $0.000001). FEE is 0 forever, so the
// (1 + FEE) factor is identically 1 and feeMicro is identically 0: there is
// no markup term anywhere to drift. If upstream reports its own cost that
// figure is authoritative; otherwise cost is recomputed from token counts
// at the catalog's exact upstream prices. If neither exists the full hold
// is kept (usageMissing) rather than guessing a smaller number the operator
// would eat silently; the excess over a later-known cost is never invented.
export function actualCostMicro({ usage, usedModel, catalog, reserved }) {
  const tin = Number.isSafeInteger(usage?.prompt_tokens) && usage.prompt_tokens >= 0 ? usage.prompt_tokens : 0;
  const tout = Number.isSafeInteger(usage?.completion_tokens) && usage.completion_tokens >= 0 ? usage.completion_tokens : 0;
  if (reserved === 0) return { cost: 0, upstreamMicro: 0, feeMicro: 0, tin, tout, usageMissing: !(tin || tout), costSource: 'free_model' };
  let usd = Number(usage?.cost);
  let costSource = 'upstream_usage_cost';
  if (!Number.isFinite(usd) || usd < 0) {
    const m = catalog.find((x) => x.id === usedModel);
    usd = m && (tin || tout) ? tin * m.pricing.prompt + tout * m.pricing.completion + m.pricing.request : NaN;
    costSource = 'catalog_pricing_x_tokens';
  }
  if (!Number.isFinite(usd)) return { cost: reserved, upstreamMicro: reserved, feeMicro: 0, tin, tout, usageMissing: true, costSource: 'hold_kept_usage_missing' };
  const upstreamMicro = Math.max(0, Math.ceil(usd * 1e6 - 1e-9));
  const feeMicro = FEE === 0 ? 0 : Math.ceil(usd * FEE * 1e6 - 1e-9); // FEE===0 forever
  return {
    cost: Math.min(reserved, Math.max(usd > 0 ? 1 : 0, upstreamMicro + feeMicro)),
    upstreamMicro, feeMicro, tin, tout, usageMissing: false, costSource,
  };
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export function validateIdempotencyKey(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length < 8 || value.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw policyErr(400, 'bad_idempotency_key', 'Idempotency-Key must be 8 to 200 safe characters');
  }
  return value;
}

// ---- Account hard limits -------------------------------------------------
// These ceilings live on the server. An API key (i.e. an agent) has no
// endpoint that can change any limit at all: the only mutation routes need
// the owner's signed-in session, and even the owner cannot set a limit
// above these ceilings, a sub-agent limit above its parent's, or turn the
// account daily cap off. The account daily cap and the per-request ceiling
// come from operator env only, and a missing/invalid value falls back to a
// small default instead of "unlimited" (fail closed).
export const MICRO = 1e6;
export const HARD = {
  maxKeys: 5,             // non-revoked keys per account (public free tier)
  maxAgents: 50,          // agents + sub-agents per account
  maxAgentDepth: 3,       // root = 1, so at most two levels of sub-agent
  maxCapMicro: 1000 * MICRO,     // any owner-set cap (key total/daily, agent daily)
  maxGrantMicro: 25 * MICRO,     // one operator credit grant
  loopLimit: 20,          // identical steps per key ...
  loopWindowMinutes: 10,  // ... inside this window (enforced in velta_reserve)
  sessionDays: 30,
  keyExpiryMaxDays: 365,
};

function envUsdMicro(env, name, fallbackUsd, maxUsd) {
  const raw = String(env?.[name] ?? '').trim();
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n <= 0) return Math.round(fallbackUsd * MICRO);
  return Math.round(Math.min(n, maxUsd) * MICRO);
}
// Total model spend per account per UTC day, account keys and every agent
// and sub-agent combined. Default $5/day; only operator env can move it,
// never above $1,000, and 0/blank/garbage means the default, not "off".
export const accountDailyCapMicro = (env = process.env) => envUsdMicro(env, 'VELTA_ACCOUNT_DAILY_CAP_USD', 5, 1000);
// Velta-sponsored paid-model pool: credits the operator grants, per UTC day
// across every account, so signed-in users without credits can call paid
// models. Blank, 0 or garbage = off. Never above $1,000. Grants carry no
// cash value and only ever add to an account; nothing can be cashed out.
export function sponsorDailyMicro(env = process.env) {
  const n = Number(String(env?.VELTA_SPONSOR_DAILY_USD ?? '').trim());
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(Math.min(n, 1000) * 1e6);
}
// Worst-case reservation one completion may hold. Default $2.
export const maxRequestMicro = (env = process.env) => envUsdMicro(env, 'VELTA_MAX_REQUEST_USD', 2, 100);

// Owner-supplied USD amount -> integer micro-credits. Rejects NaN, negative,
// sub-micro dust that rounds to a different value than typed at 6dp, and
// anything above the server ceiling. `allowZero` is for "no cap" fields.
export function usdToMicro(value, { allowZero = false, maxMicro = HARD.maxCapMicro, field = 'amount' } = {}) {
  if (value === null || value === undefined || value === '') {
    if (allowZero) return 0;
    throw policyErr(400, 'bad_amount', `${field} is required`);
  }
  const n = typeof value === 'number' ? value : (/^\d+(\.\d{1,6})?$/.test(String(value).trim()) ? Number(value) : NaN);
  if (!Number.isFinite(n) || n < 0) throw policyErr(400, 'bad_amount', `${field} must be a non-negative amount`);
  const micro = Math.round(n * MICRO);
  if (Math.abs(n * MICRO - micro) > 0.001) throw policyErr(400, 'bad_amount', `${field} may have at most 6 decimal places`);
  if (micro === 0 && !allowZero) throw policyErr(400, 'bad_amount', `${field} must be more than 0`);
  if (micro > maxMicro) throw policyErr(400, 'limit_too_high', `${field} cannot exceed the server ceiling of $${maxMicro / MICRO}`);
  return micro;
}

// A sub-agent limit can only narrow its parent's. 0 means "no own cap" for a
// root agent, but under a capped parent 0 inherits the parent cap instead of
// escaping it. (velta_reserve also checks every ancestor on every call, so
// lowering a parent later binds existing children immediately.)
export function narrowCap(childMicro, parentMicro, field = 'daily_cap') {
  const parent = Number(parentMicro) || 0;
  if (!parent) return childMicro;
  if (!childMicro) return parent;
  if (childMicro > parent) {
    throw policyErr(400, 'limit_above_parent', `${field} cannot exceed the parent agent's cap of $${parent / MICRO}`);
  }
  return childMicro;
}

export function agentDepth(parent) {
  if (!parent) return 1;
  const d = (Number(parent.depth) || 1) + 1;
  if (d > HARD.maxAgentDepth) throw policyErr(400, 'agent_too_deep', `Sub-agents may nest at most ${HARD.maxAgentDepth} levels`);
  return d;
}

// Revoked is terminal: a revoked key can never be resumed, only replaced.
export function keyTransition(from, to) {
  if (!['active', 'paused'].includes(to)) throw policyErr(400, 'bad_status', 'status must be active or paused');
  if (from === 'revoked') throw policyErr(409, 'key_revoked', 'A revoked key cannot be reactivated; create a new key');
  if (!['active', 'paused'].includes(from)) throw policyErr(409, 'bad_status', `Key is ${from}`);
  return to;
}

export function keyExpiryDays(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > HARD.keyExpiryMaxDays) {
    throw policyErr(400, 'bad_expiry', `expires_days must be an integer from 1 to ${HARD.keyExpiryMaxDays}`);
  }
  return n;
}

// ---- Server-side sessions -------------------------------------------------
// The cookie carries a random token plus an HMAC so garbage cookies never
// reach the database; the database stores only sha256(token), with an
// expiry and a revocation timestamp, so sign-out and operator action kill
// a session immediately instead of waiting for a self-contained JWT to age.
const hmac = (secret, v) => crypto.createHmac('sha256', secret).update(v).digest('base64url');
export function signSessionToken(token, secret) { return `${token}.${hmac(secret, token)}`; }
export function parseSessionToken(value, secret) {
  if (!value || !secret || typeof value !== 'string') return null;
  const i = value.lastIndexOf('.');
  if (i < 1) return null;
  const token = value.slice(0, i), sig = value.slice(i + 1);
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return null;
  const good = hmac(secret, token);
  if (good.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(sig))) return null;
  return token;
}
export const pkceChallenge = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');
export function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function configStatus(env = {}) {
  const has = (k) => !!String(env[k] || '').trim();
  const database = has('DATABASE_URL');
  const session = has('SESSION_SECRET');
  const google = has('GOOGLE_CLIENT_ID') && has('GOOGLE_CLIENT_SECRET');
  const openrouter = has('OPENROUTER_API_KEY');
  const operator = has('VELTA_OPERATOR_EMAILS');
  const appUrl = has('APP_URL');
  const killSwitch = /^(1|true|yes|on)$/i.test(String(env.VELTA_KILL_SWITCH || '').trim());
  // Public sign-up: any verified Google account. No allowlist gates
  // sign-in, keys or completions; the operator list only gates operator
  // powers, and missing operator config never blocks the public free tier.
  const flagOne = (k) => String(env[k] || '').trim() === '1';
  const pinnedVault = String(env.VELTA_VAULT_ADDRESS || '').trim().toLowerCase() === DEPLOYED_VAULT_ADDRESS;
  // Configured != enabled: env can be fully set while no signer/settlement
  // is wired, and status must say so instead of a hardcoded false that
  // would keep lying after wiring (or a hardcoded true before it).
  const vaultBillingConfigured = flagOne('VELTA_VAULT_ENABLED') && pinnedVault && has('VELTA_OPERATOR_KEY');
  const x402Configured = flagOne('VELTA_X402_ENABLED') && pinnedVault
    && has('VELTA_X402_DOMAIN_NAME') && has('VELTA_X402_DOMAIN_VERSION');
  // Operator test mode (lib/vault-billing.js gates, mirrored here for
  // status): explicit test flags + pinned vault + operator on the test
  // allowlist + durable journal DB + kill switches off + NO operator key
  // in web env. Test mode is not public billing/x402 and never opens
  // top-ups (audit flag governs that, still unset).
  const testAllowlist = split(String(env.VELTA_VAULT_ALLOWLIST || '').replace(/\s+/g, ','))
    .map((x) => x.toLowerCase());
  const vaultKill = flagOne('VELTA_VAULT_KILL_SWITCH');
  const billingTestMode = flagOne('VELTA_VAULT_ENABLED')
    && flagOne('VELTA_VAULT_BILLING_TEST_ENABLED') && pinnedVault
    && testAllowlist.includes(VAULT_OPERATOR_ADDRESS) && database
    && !killSwitch && !vaultKill && !has('VELTA_OPERATOR_KEY');
  const x402TestMode = billingTestMode && flagOne('VELTA_X402_ENABLED')
    && flagOne('VELTA_X402_TEST_ENABLED')
    && has('VELTA_X402_DOMAIN_NAME') && has('VELTA_X402_DOMAIN_VERSION');
  const signInReady = database && session && google && appUrl;
  const setupComplete = signInReady && openrouter;
  return {
    database, session, google, openrouter, operator, appUrl,
    publicSignUp: signInReady,
    signInReady, setupComplete, killSwitch,
    completionsEnabled: setupComplete && !killSwitch,
    paymentsEnabled: false,
    // Money balance / top-up intake: fail-closed. No deposit address, card
    // or wallet intake exists; the only balance is operator-issued test
    // credits with no cash value (see /api/balance). fee is 0 forever.
    moneyBalanceEnabled: false,
    topupsEnabled: false,
    vaultBillingConfigured,
    billingEnabled: vaultBillingConfigured && VAULT_SIGNING_WIRED,
    billingTestMode,
    x402Configured,
    x402Enabled: x402Configured && X402_SETTLEMENT_WIRED,
    x402TestMode,
    fee: FEE,
    paidModelsEnabled: paidModelsEnabled(env),
    upstreamFunded: flagOn(env.VELTA_UPSTREAM_FUNDED),
    // Operator-sponsored paid-model pool, USD per UTC day across all
    // accounts; 0 when off or when paid models are off.
    sponsoredPoolUsdPerDay: paidModelsEnabled(env) ? sponsorDailyMicro(env) / 1e6 : 0,
    // DDG lite answers 403 from production egress (verified live
    // 2026-12-17); default off behind VELTA_WEB_SEARCH pending deploy
    // verification. Tavily/Brave also need their server key present.
    webSearchEnabled: webSearchConfig(env).available,
    webSearchProvider: webSearchConfig(env).provider,
    byokEnabled: false,
    freeTierOnly: freeModelsOnly(env),
    freeModelsOnly: freeModelsOnly(env),
    freePerMinute: FREE_LIMITS.perMinute,
    freePerDay: FREE_LIMITS.perDay,
    freePerAccountPerDay: FREE_LIMITS.perAccountPerDay,
    // $VELTA holder tier (lib/holder.js): read-only, off unless the operator
    // sets both VELTA_HOLDER_TIER and VELTA_HOLDER_MIN.
    holderTierEnabled: flagOn(env.VELTA_HOLDER_TIER) && /^[1-9][0-9]{0,30}$/.test(String(env.VELTA_HOLDER_MIN ?? '').trim()),
    // Daily holder credits pool, USD per UTC day split equally; 0 when off.
    holderPoolUsdPerDay: holderPoolConfig(env).poolMicro / 1e6,
    // Holder reserve: paid-model credits for active holders once the general
    // sponsored pool is used up for the day.
    holderReserveUsdPerDay: holderReserveConfig(env).reserveMicro / 1e6,
    // Tool directory (lib/directory.js): free listings and calls, no money.
    directoryEnabled: flagOn(env.VELTA_DIRECTORY),
    maxKeysPerAccount: HARD.maxKeys,
    streamingEnabled: setupComplete && !killSwitch && streamingEnabled(env),
    // Operator-set hard ceilings (not secrets): shown in the console so the
    // limits an agent runs under are never a surprise.
    accountDailyCapUsd: accountDailyCapMicro(env) / MICRO,
    maxRequestUsd: maxRequestMicro(env) / MICRO,
  };
}

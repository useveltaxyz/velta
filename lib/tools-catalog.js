// Broad, browsable model catalog + deterministic route preview.
//
// Browsing is deliberately wider than calling: every model OpenRouter lists
// with complete, sane text pricing is shown, each marked with
// `completion_allowlisted`. Only the allowlisted ones can ever be called, and
// only through lib/core.js (account auth, per-account quota, kill switch, reservations).
// This module never calls a model and never stores a prompt.
import { ALIASES, FEE, allowedModels, freeModelsOnly, freeTiers, inputTokenUpperBound, pickTier, sanitizeFreeCatalog, tiersFromEnv } from './policy.js';
import { bad, boolArg, enumArg, fetchJson, intArg, iso, strArg, strictObject, toolErr } from './tools-common.js';

export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export const CATALOG_CACHE_MS = 10 * 60 * 1000;
// provider/model (optional ~ latest prefix, optional :variant suffix).
// Segments must start alphanumeric and ".." is banned, so "../evil" and
// similar path-like ids never reach the catalog.
const ID_RE = /^(?!.*\.\.)~?[A-Za-z0-9][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9][A-Za-z0-9._~:-]*)+$/;

// USD per token. Rejects -1 sentinels, NaN, missing values and nonsense.
function tokenPrice(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < 1 ? n : null;
}

const strings = (v, max = 12) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.length <= 40).slice(0, max) : []);
const per1m = (n) => +(n * 1e6).toFixed(6);

/**
 * Keep only models with complete, valid text pricing. Dropped: negative or
 * sentinel (-1) prices, missing prompt/completion price, free-of-charge
 * listings (0 and 0 — pricing there is not a commitment we can quote),
 * malformed ids, duplicates and models that do not output text.
 */
export function sanitizeBroadCatalog(data, allowed = []) {
  const allow = new Set(allowed);
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(data) ? data : []) {
    if (!m || typeof m.id !== 'string' || m.id.length > 160 || !ID_RE.test(m.id) || m.id.startsWith('velta/')) continue;
    if (seen.has(m.id)) continue;
    const prompt = tokenPrice(m.pricing?.prompt);
    const completion = tokenPrice(m.pricing?.completion);
    const request = m.pricing?.request === undefined ? 0 : tokenPrice(m.pricing.request);
    if (prompt === null || completion === null || request === null || (prompt === 0 && completion === 0)) continue;
    const outputs = strings(m.architecture?.output_modalities);
    if (outputs.length && !outputs.includes('text')) continue;
    seen.add(m.id);
    const allowlisted = allow.has(m.id) || allow.has('*');
    out.push({
      id: m.id,
      name: typeof m.name === 'string' ? m.name.slice(0, 160) : m.id,
      provider: m.id.split('/')[0],
      context_length: Number.isSafeInteger(m.context_length) && m.context_length > 0 ? m.context_length : null,
      max_completion_tokens: Number.isSafeInteger(m.top_provider?.max_completion_tokens) && m.top_provider.max_completion_tokens > 0
        ? m.top_provider.max_completion_tokens : null,
      input_modalities: strings(m.architecture?.input_modalities),
      output_modalities: outputs,
      // Upstream list price, quoted as-is. The Velta account price (upstream
      // at upstream cost, no markup) exists only for models that can actually be called here.
      upstream_pricing_usd: { prompt_per_1m: per1m(prompt), completion_per_1m: per1m(completion), request: +request.toFixed(8) },
      velta_pricing_usd: allowlisted
        ? { prompt_per_1m: per1m(prompt * (1 + FEE)), completion_per_1m: per1m(completion * (1 + FEE)), request: +(request * (1 + FEE)).toFixed(8) }
        : null,
      completion_allowlisted: allowlisted,
      _raw: { prompt, completion, request },
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const strip = ({ _raw, ...m }) => m;

let cache = null; // { models, free, fetchedAt, until }
export function _resetCatalogCache() { cache = null; }

/**
 * Cached for 10 minutes per instance. If a refresh fails we serve the last
 * good copy flagged `stale` for browsing only — completions use their own
 * fail-closed pricing path in lib/core.js and never read this cache.
 */
export async function getBroadCatalog({ fetchFn = fetch, env = process.env, now = Date.now() } = {}) {
  if (cache && cache.until > now) return { models: cache.models, free: cache.free, fetched_at: iso(cache.fetchedAt), stale: false };
  const tiers = tiersFromEnv(env);
  // "*" (every priced model) only counts as callable when paid mode is on.
  const allowed = allowedModels(env, tiers).filter((id) => id !== '*' || !freeModelsOnly(env));
  let json;
  try {
    const r = await fetchJson(OPENROUTER_MODELS_URL, { fetchFn, timeoutMs: 12000, maxBytes: 8 * 1024 * 1024 });
    if (!r.ok || !Array.isArray(r.json?.data)) throw new Error(`status ${r.status}`);
    json = r.json;
  } catch {
    if (cache) return { models: cache.models, free: cache.free, fetched_at: iso(cache.fetchedAt), stale: true };
    throw toolErr(503, 'catalog_unavailable', 'The model catalog is temporarily unavailable');
  }
  const models = sanitizeBroadCatalog(json.data, allowed);
  if (!models.length) {
    if (cache) return { models: cache.models, free: cache.free, fetched_at: iso(cache.fetchedAt), stale: true };
    throw toolErr(503, 'catalog_unavailable', 'The model catalog returned no models with valid pricing');
  }
  // Verified $0 :free models, kept apart: the broad list excludes them on
  // purpose, but they are what the live free tier actually calls.
  const free = sanitizeFreeCatalog(json.data);
  cache = { models, free, fetchedAt: now, until: now + CATALOG_CACHE_MS };
  return { models, free, fetched_at: iso(now), stale: false };
}

export const CATALOG_SORTS = ['id', 'prompt_price', 'completion_price', 'context'];

export function queryCatalog(models, args = {}) {
  const a = strictObject(args, ['q', 'provider', 'completion_allowlisted', 'min_context', 'sort', 'limit', 'offset']);
  const q = strArg(a.q, 'q', { max: 100, optional: true })?.toLowerCase();
  const provider = strArg(a.provider, 'provider', { max: 60, optional: true })?.toLowerCase();
  const allowlisted = boolArg(a.completion_allowlisted, 'completion_allowlisted');
  const minContext = intArg(a.min_context, 'min_context', { min: 0, max: 10000000, fallback: 0 });
  const sort = enumArg(a.sort, 'sort', CATALOG_SORTS, 'id');
  const limit = intArg(a.limit, 'limit', { min: 1, max: 200, fallback: 50 });
  const offset = intArg(a.offset, 'offset', { min: 0, max: 100000, fallback: 0 });

  let rows = models.filter((m) =>
    (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)) &&
    (!provider || m.provider.toLowerCase() === provider) &&
    (allowlisted === undefined || m.completion_allowlisted === allowlisted) &&
    (!minContext || (m.context_length || 0) >= minContext));
  const by = {
    id: (x, y) => x.id.localeCompare(y.id),
    prompt_price: (x, y) => x._raw.prompt - y._raw.prompt || x.id.localeCompare(y.id),
    completion_price: (x, y) => x._raw.completion - y._raw.completion || x.id.localeCompare(y.id),
    context: (x, y) => (y.context_length || 0) - (x.context_length || 0) || x.id.localeCompare(y.id),
  }[sort];
  rows = [...rows].sort(by);
  return { total: rows.length, limit, offset, sort, data: rows.slice(offset, offset + limit).map(strip) };
}

export async function catalogTool(args = {}, deps = {}) {
  const { models, fetched_at, stale } = await getBroadCatalog(deps);
  return {
    source: 'OpenRouter public model list',
    fetched_at,
    stale,
    catalog_models: models.length,
    completion_allowlisted_models: models.filter((m) => m.completion_allowlisted).length,
    aliases: ALIASES,
    note: 'Browsing only. A model is callable in the Velta free tier only when completion_allowlisted is true, and then only for signed-in accounts while the kill switch is off. Models with sentinel, negative, missing or zero pricing are excluded.',
    ...queryCatalog(models, args),
  };
}

const MODES = { auto: 'velta/auto', cheap: 'velta/auto:cheap', top: 'velta/auto:top' };

/**
 * Deterministic preview of the velta/auto heuristic. Same tier picker the
 * completions path uses (lib/policy.js pickTier), no model call, no storage:
 * the prompt is inspected in memory and discarded with the request.
 */
export function routePreview(models, args = {}, env = process.env, free = []) {
  const a = strictObject(args, ['prompt', 'mode', 'max_tokens']);
  const prompt = strArg(a.prompt, 'prompt', { max: 8000 });
  const mode = enumArg(a.mode, 'mode', Object.keys(MODES), 'auto');
  const maxTokens = intArg(a.max_tokens, 'max_tokens', { min: 1, max: 4096, fallback: 512 });
  if (!prompt) throw bad('prompt is required');

  // Preview the tiers a real call uses. On the free tier (the live default)
  // that is the verified $0 :free models, the same freeTiers() the
  // completion path routes to, so the preview never picks a model a free
  // account cannot call.
  const freeOnly = freeModelsOnly(env);
  const zero = { prompt_per_1m: 0, completion_per_1m: 0, request: 0 };
  const freeRows = free.map((m) => ({
    id: m.id, name: m.name, provider: m.id.split('/')[0], context_length: m.context_length,
    upstream_pricing_usd: zero, velta_pricing_usd: zero, completion_allowlisted: true,
    _raw: { prompt: 0, completion: 0, request: 0 },
  }));
  const tiers = freeOnly ? freeTiers(free) : tiersFromEnv(env);
  const allowed = freeOnly ? free.map((m) => m.id) : allowedModels(env, tiers);
  const messages = [{ role: 'user', content: prompt }];
  const [tier, why] = pickTier(messages, MODES[mode]);
  const byId = new Map([...models, ...freeRows].map((m) => [m.id, m]));
  const tierIds = (tiers[tier] || []).filter((id) => allowed.includes('*') || allowed.includes(id));
  const present = tierIds.map((id) => byId.get(id)).filter(Boolean);
  const missing = tierIds.filter((id) => !byId.has(id));
  if (!present.length) {
    throw toolErr(503, 'pricing_unavailable', `No allowlisted ${tier} model currently has verified pricing, so no route can be previewed`);
  }
  const pick = present[0];
  const inputUpper = inputTokenUpperBound(messages);
  const estimate = (m, fee = 1 + FEE) => +(((inputUpper * m._raw.prompt) + (maxTokens * m._raw.completion) + m._raw.request) * fee).toFixed(8);
  const contextFits = (m) => !m.context_length || inputUpper + maxTokens <= m.context_length;

  // Cheapest browsable alternatives that could hold the request. Price order
  // only — this is not a quality ranking and none of them is callable here
  // unless flagged.
  const alternatives = models
    .filter((m) => m.id !== pick.id && contextFits(m))
    .map((m) => ({ m, cost: estimate(m, 1) }))
    .sort((x, y) => x.cost - y.cost || x.m.id.localeCompare(y.m.id))
    .slice(0, 3)
    .map(({ m, cost }) => ({
      id: m.id, context_length: m.context_length,
      upstream_pricing_usd: m.upstream_pricing_usd,
      completion_allowlisted: m.completion_allowlisted,
      estimated_upstream_usd_upper_bound: cost,
    }));

  return {
    mode,
    alias: MODES[mode],
    tier,
    reason: why,
    pick: {
      id: pick.id, name: pick.name, context_length: pick.context_length,
      upstream_pricing_usd: pick.upstream_pricing_usd,
      velta_pricing_usd: pick.velta_pricing_usd,
      completion_allowlisted: true,
      context_fits_upper_bound: contextFits(pick),
    },
    fallbacks: present.slice(1).map((m) => ({ id: m.id, velta_pricing_usd: m.velta_pricing_usd, context_length: m.context_length })),
    tier_models_without_verified_pricing: missing,
    input_tokens_upper_bound: inputUpper,
    max_tokens: maxTokens,
    // Conservative ceiling: UTF-8 bytes as tokens, full max_tokens out,
    // upstream cost, no markup. A real call settles on actual usage and is usually less.
    estimated_max_usd: estimate(pick),
    catalog_alternatives_by_price: alternatives,
    stored: false,
    note: 'Preview only: no model was called, nothing was stored or charged. The live free tier may fall back within the tier, and completions still require a signed-in account and the kill switch off.',
  };
}

export async function routePreviewTool(args = {}, deps = {}) {
  const { models, free, fetched_at, stale } = await getBroadCatalog(deps);
  return { ...routePreview(models, args, deps.env || process.env, free), catalog_fetched_at: fetched_at, catalog_stale: stale };
}

/* ---------------- Compare, cheapest-for-a-workload, batch preview ---------------- */

function workload(a) {
  const input = intArg(a.input_tokens, 'input_tokens', { min: 0, max: 10000000, fallback: 10000 });
  const output = intArg(a.output_tokens, 'output_tokens', { min: 0, max: 1000000, fallback: 2000 });
  if (!input && !output) throw bad('input_tokens and output_tokens cannot both be 0');
  return { input, output };
}

const upstreamCost = (m, { input, output }) => +((input * m._raw.prompt) + (output * m._raw.completion) + m._raw.request).toFixed(8);
const fits = (m, { input, output }) => (m.context_length ? input + output <= m.context_length : null);

const pricedRow = (m, w) => ({
  id: m.id, name: m.name, provider: m.provider,
  context_length: m.context_length, max_completion_tokens: m.max_completion_tokens,
  input_modalities: m.input_modalities,
  upstream_pricing_usd: m.upstream_pricing_usd,
  velta_pricing_usd: m.velta_pricing_usd,
  completion_allowlisted: m.completion_allowlisted,
  context_fits_workload: fits(m, w),
  estimated_upstream_usd: upstreamCost(m, w),
});

/**
 * Side-by-side catalog facts for 2-5 exact model ids, priced for one stated
 * workload. Price and context only: Velta has no benchmark data, so nothing
 * here ranks quality.
 */
export function modelCompare(models, args = {}) {
  const a = strictObject(args, ['ids', 'input_tokens', 'output_tokens']);
  if (!Array.isArray(a.ids) || a.ids.length < 2 || a.ids.length > 5) throw bad('ids must be an array of 2 to 5 exact model ids');
  const ids = a.ids.map((v, i) => strArg(v, `ids[${i}]`, { max: 160 }));
  if (new Set(ids).size !== ids.length) throw bad('ids must be distinct');
  const w = workload(a);
  const byId = new Map(models.map((m) => [m.id, m]));
  const found = ids.map((id) => byId.get(id)).filter(Boolean);
  const missing = ids.filter((id) => !byId.has(id));
  if (!found.length) throw toolErr(404, 'models_not_found', `None of those ids is in the catalog. Search velta_models_catalog first; ids are exact, e.g. openai/gpt-4o-mini. Missing: ${missing.join(', ')}`);
  const best = (key, dir = 1) => [...found].sort((x, y) => dir * (key(x) - key(y)) || x.id.localeCompare(y.id))[0].id;
  return {
    workload: { input_tokens: w.input, output_tokens: w.output, requests: 1 },
    models: found.map((m) => pricedRow(m, w)),
    missing_ids: missing,
    cheapest_for_workload: best((m) => upstreamCost(m, w)),
    cheapest_prompt_price: best((m) => m._raw.prompt),
    cheapest_completion_price: best((m) => m._raw.completion),
    largest_context: found.some((m) => m.context_length) ? best((m) => m.context_length || 0, -1) : null,
    note: 'Catalog list prices for the stated workload, one request, upstream (no Velta markup). No quality ranking: Velta holds no benchmark data. Only completion_allowlisted models can be called in the free tier; only allowlisted free models can be called.',
  };
}

export async function modelCompareTool(args = {}, deps = {}) {
  const { models, fetched_at, stale } = await getBroadCatalog(deps);
  return { ...modelCompare(models, args), catalog_fetched_at: fetched_at, catalog_stale: stale };
}

/** Cheapest catalog models for a stated workload, with honest exclusions. */
export function modelsCheapest(models, args = {}) {
  const a = strictObject(args, ['input_tokens', 'output_tokens', 'min_context', 'provider', 'completion_allowlisted', 'limit']);
  const w = workload(a);
  const minContext = intArg(a.min_context, 'min_context', { min: 0, max: 10000000, fallback: 0 });
  const provider = strArg(a.provider, 'provider', { max: 60, optional: true })?.toLowerCase();
  const allowlisted = boolArg(a.completion_allowlisted, 'completion_allowlisted');
  const limit = intArg(a.limit, 'limit', { min: 1, max: 10, fallback: 5 });
  const rows = models.filter((m) =>
    fits(m, w) !== false &&
    (!minContext || (m.context_length || 0) >= minContext) &&
    (!provider || m.provider.toLowerCase() === provider) &&
    (allowlisted === undefined || m.completion_allowlisted === allowlisted));
  return {
    workload: { input_tokens: w.input, output_tokens: w.output, requests: 1 },
    considered: rows.length,
    models: [...rows]
      .sort((x, y) => upstreamCost(x, w) - upstreamCost(y, w) || x.id.localeCompare(y.id))
      .slice(0, limit).map((m) => pricedRow(m, w)),
    note: 'Cheapest by catalog list price for this workload, one request, upstream. Models whose known context cannot hold the workload are excluded; unknown context is flagged, not assumed. Cheapest is not best, and only completion_allowlisted models can be called in the free tier.',
  };
}

export async function modelsCheapestTool(args = {}, deps = {}) {
  const { models, fetched_at, stale } = await getBroadCatalog(deps);
  return { ...modelsCheapest(models, args), catalog_fetched_at: fetched_at, catalog_stale: stale };
}

/**
 * Route preview for up to 8 prompts in one call. Same deterministic heuristic
 * as velta_route_preview; prompts are inspected in memory, never echoed back,
 * stored or sent to a model.
 */
export function routePreviewBatch(models, args = {}, env = process.env, free = []) {
  const a = strictObject(args, ['prompts', 'mode', 'max_tokens']);
  if (!Array.isArray(a.prompts) || a.prompts.length < 1 || a.prompts.length > 8) throw bad('prompts must be an array of 1 to 8 prompts');
  const prompts = a.prompts.map((v, i) => strArg(v, `prompts[${i}]`, { max: 8000 }));
  if (prompts.reduce((n, p) => n + p.length, 0) > 24000) throw bad('prompts are too long together (24000 characters max)');
  const results = prompts.map((prompt, index) => {
    const r = routePreview(models, { prompt, mode: a.mode, max_tokens: a.max_tokens }, env, free);
    return {
      index, tier: r.tier, reason: r.reason,
      pick: r.pick.id, fallbacks: r.fallbacks.map((f) => f.id),
      input_tokens_upper_bound: r.input_tokens_upper_bound,
      context_fits_upper_bound: r.pick.context_fits_upper_bound,
      estimated_max_usd: r.estimated_max_usd,
    };
  });
  const tiers = {};
  for (const r of results) tiers[r.tier] = (tiers[r.tier] || 0) + 1;
  return {
    count: results.length, tiers, results,
    estimated_max_usd_total: +results.reduce((n, r) => n + r.estimated_max_usd, 0).toFixed(8),
    stored: false,
    note: 'Preview only, in prompt order, prompts not echoed: no model was called and nothing was stored or charged. Estimates are the same conservative ceiling as velta_route_preview.',
  };
}

export async function routePreviewBatchTool(args = {}, deps = {}) {
  const { models, free, fetched_at, stale } = await getBroadCatalog(deps);
  return { ...routePreviewBatch(models, args, deps.env || process.env, free), catalog_fetched_at: fetched_at, catalog_stale: stale };
}

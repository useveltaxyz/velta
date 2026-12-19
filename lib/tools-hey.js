// HEY Research Lab builder facts for one Robinhood Chain contract, read from
// HEY's public Partner Card API and passed through in HEY's own words.
//
// Rules of use (heyresearch.xyz/developers/partners), enforced here:
// - Always return project_link whenever a HEY line is shown.
// - Print HEY's wording (hey_status_label etc.), never Velta's own terms.
// - Never print a null count as zero: null stays null, marked "not measured".
// - If activity_applies_to_token is false, do not tie the project or its
//   activity to the token.
// - No score, grade or safe/unsafe reading. Building says nothing about what
//   a token will do.
// - On 400/429/5xx, show nothing rather than guess. A 404 only says HEY has
//   not published a project for this contract.
// - Cache at most a minute.
// Calls carry `x-hey-integration: velta/0.3.0`; HEY_API_KEY (a free HEY key), when
// set, makes Velta a counted partner. The key never leaves the server.
import { fetchJson, iso, strictObject, toolErr, upstreamErr, upstreamRateLimited } from './tools-common.js';
import { evmAddress } from './tools-chain.js';

export const HEY_BASE = 'https://heyresearch.xyz';
export const HEY_INTEGRATION = 'velta/0.3.0';
export const HEY_NOTE = 'HEY reports what a team has shipped and whose contract this is. It is not a safety rating, a score or a verdict on the token, and it says nothing about what the token will do.';
const CACHE_MS = 60_000;
const cache = new Map();

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const shipOf = (s) => (s && typeof s === 'object' ? pick(s, ['title', 'url', 'timestamp', 'kind', 'evidence_link']) : null);

export function shapeHeyCard(card) {
  const applies = card?.activity_applies_to_token !== false;
  const base = {
    source: 'HEY Research Lab',
    contract_address: card?.contract_address ?? null,
    chain_id: card?.chain_id ?? 4663,
    token_verification: card?.token_verification ?? null,
    token_verification_label: card?.token_verification_label ?? null,
    activity_applies_to_token: applies,
    as_of: card?.as_of ?? null,
    hey_disclaimer: card?.disclaimer ?? null,
    note: HEY_NOTE,
  };
  if (!applies) {
    return {
      ...base,
      note: `${HEY_NOTE} HEY says this contract does not match the project it names, so no project or activity is attributed to it here.`,
    };
  }
  const ships = card?.meaningful_ships_30d;
  return {
    ...base,
    hey_project_name: card?.hey_project_name ?? null,
    project_link: card?.project_link ?? card?.hey_project_url ?? null,
    hey_status_label: card?.hey_status_label ?? null,
    hey_status_help: card?.hey_status_help ?? null,
    research_level: card?.research_level ?? null,
    verified_builder: card?.shows_verified_builder === true,
    meaningful_ships_30d: typeof ships === 'number' ? ships : null,
    ...(typeof ships === 'number' ? {} : { meaningful_ships_30d_note: 'not measured' }),
    latest_meaningful_ship: shipOf(card?.latest_meaningful_ship),
    repo_url: card?.repo_url ?? null,
  };
}

export async function heyBuilder(args = {}, deps = {}) {
  const a = strictObject(args, ['address']);
  const address = evmAddress(a.address);
  const env = deps.env || process.env;
  const now = deps.now ?? Date.now();
  const hit = cache.get(address);
  if (!deps.noCache && hit && now - hit.at < CACHE_MS) return hit.value;

  const headers = { accept: 'application/json', 'x-hey-integration': HEY_INTEGRATION };
  const key = String(env.HEY_API_KEY || '').trim();
  if (key) headers.authorization = `Bearer ${key}`;
  let r;
  try {
    r = await fetchJson(`${HEY_BASE}/api/v1/builder?chain=4663&token=${address}`, {
      fetchFn: deps.fetchFn, timeoutMs: 8000, maxBytes: 256 * 1024, headers,
    });
  } catch (e) {
    if (e.code === 'upstream_too_large') throw e;
    throw upstreamErr('HEY Research Lab');
  }
  if (r.status === 429) throw upstreamRateLimited('HEY Research Lab');
  if (r.status === 400) throw toolErr(400, 'invalid_request', 'HEY does not index this address on Robinhood Chain');

  let value;
  if (r.status === 404) {
    value = {
      source: 'HEY Research Lab', contract_address: address, chain_id: 4663, found: false,
      note: 'HEY has not published a project for this contract. That is not a verdict either way.',
      scan_url: typeof r.json?.scan_url === 'string' ? r.json.scan_url : null,
      read_at: iso(now),
    };
  } else if (!r.ok || !r.json || typeof r.json !== 'object') {
    throw upstreamErr('HEY Research Lab');
  } else {
    value = { found: true, ...shapeHeyCard(r.json), read_at: iso(now) };
  }
  cache.set(address, { at: now, value });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}

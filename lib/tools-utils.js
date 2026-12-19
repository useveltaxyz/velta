// Small exact utilities agents keep getting wrong by hand: Keccak/SHA-256,
// chain unit conversion, time, and daily reference FX. Everything except FX
// is computed locally; FX is one fixed public endpoint, cached, no key.
import { createHash } from 'node:crypto';
import { bad, enumArg, fetchJson, intArg, iso, strArg, strictObject, toolErr, upstreamErr, upstreamRateLimited } from './tools-common.js';
import { checksumAddress, keccak256 } from './tools-keccak.js';
import { formatUnits } from './tools-chain.js';

/** Keccak-256 (Ethereum) or SHA-256 of text or hex. Nothing is stored. */
export function hashTool(args = {}) {
  const a = strictObject(args, ['text', 'hex', 'algorithm']);
  if ((a.text === undefined) === (a.hex === undefined)) throw bad('Give exactly one of text or hex');
  const algorithm = enumArg(a.algorithm, 'algorithm', ['keccak256', 'sha256'], 'keccak256');
  let bytes;
  let text = null;
  if (a.text !== undefined) {
    if (typeof a.text !== 'string' || a.text.length > 8000) throw bad('text must be a string of at most 8000 characters');
    text = a.text;
    bytes = Buffer.from(text, 'utf8');
  } else {
    const hex = strArg(a.hex, 'hex', { max: 8194 });
    if (!/^0x([0-9a-fA-F]{2})*$/.test(hex)) throw bad('hex must be 0x-prefixed even-length hex');
    bytes = Buffer.from(hex.slice(2), 'hex');
  }
  const digest = algorithm === 'keccak256' ? keccak256(bytes) : createHash('sha256').update(bytes).digest();
  const hash = `0x${digest.toString('hex')}`;
  const out = {
    algorithm, hash, input_bytes: bytes.length,
    note: algorithm === 'keccak256'
      ? 'Ethereum Keccak-256, not FIPS SHA3-256 (different padding). Computed locally; the input is not stored or logged by this tool.'
      : 'SHA-256. Computed locally; the input is not stored or logged by this tool.',
  };
  // The two things people hash here: a function signature, an address.
  if (algorithm === 'keccak256' && text && /^[A-Za-z_][A-Za-z0-9_]*\([A-Za-z0-9_[\],()]*\)$/.test(text.trim())) {
    out.function_selector = hash.slice(0, 10);
  }
  if (text && /^0x[0-9a-fA-F]{40}$/.test(text.trim())) out.checksummed_address = checksumAddress(text.trim());
  return out;
}

const UNITS = {
  wei: { family: 'evm', exp: 0 }, gwei: { family: 'evm', exp: 9 }, ether: { family: 'evm', exp: 18 },
  lamports: { family: 'solana', exp: 0 }, sol: { family: 'solana', exp: 9 },
  raw: { family: 'token', exp: 0 }, human: { family: 'token', exp: null },
};

/**
 * Exact decimal unit conversion (BigInt, no floats): wei/gwei/ether,
 * lamports/SOL, or token raw/human at a stated decimals.
 */
export function unitConvert(args = {}) {
  const a = strictObject(args, ['amount', 'from', 'to', 'decimals']);
  const amount = strArg(typeof a.amount === 'number' ? String(a.amount) : a.amount, 'amount', { max: 100 });
  const m = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!m) throw bad('amount must be a non-negative decimal string like "1.5" (no exponent, no sign, no separators)');
  const from = enumArg(a.from, 'from', Object.keys(UNITS), undefined) || (() => { throw bad(`from is required, one of: ${Object.keys(UNITS).join(', ')}`); })();
  const to = enumArg(a.to, 'to', Object.keys(UNITS), undefined) || (() => { throw bad(`to is required, one of: ${Object.keys(UNITS).join(', ')}`); })();
  if (UNITS[from].family !== UNITS[to].family) throw bad(`Cannot convert ${from} to ${to}: different unit families (evm, solana, token). A price is needed for that, and this tool does not invent one.`);
  let decimals = null;
  if (UNITS[from].family === 'token') {
    decimals = intArg(a.decimals, 'decimals', { min: 0, max: 36, fallback: undefined });
    if (decimals === undefined) throw bad('decimals is required for token raw/human conversion (read it with velta_token_info)');
  } else if (a.decimals !== undefined) throw bad('decimals only applies to token raw/human conversion');
  const exp = (u) => (UNITS[u].exp === null ? decimals : UNITS[u].exp);
  const digits = BigInt(m[1] + (m[2] || ''));
  const frac = (m[2] || '').length;
  // result = digits * 10^(fromExp - toExp - frac), kept exact either way.
  const scale = frac + exp(to) - exp(from);
  const result = scale <= 0 ? (digits * 10n ** BigInt(-scale)).toString() : formatUnits(digits, scale);
  const baseScale = frac - exp(from);
  return {
    amount, from, to, ...(decimals !== null ? { decimals } : {}),
    result, exact: true,
    is_integer_base_units: baseScale <= 0 || digits % 10n ** BigInt(baseScale) === 0n,
    note: 'Exact decimal arithmetic, no floats and no price. On-chain amounts are integer base units (wei, lamports, raw); is_integer_base_units says whether this amount is one.',
  };
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Current time, or convert a Unix timestamp / ISO date, in UTC and one timezone. */
export function timeTool(args = {}, deps = {}) {
  const a = strictObject(args, ['unix_seconds', 'iso', 'timezone']);
  if (a.unix_seconds !== undefined && a.iso !== undefined) throw bad('Give unix_seconds or iso, not both');
  let ms;
  let input = 'now';
  if (a.unix_seconds !== undefined) {
    const seconds = intArg(a.unix_seconds, 'unix_seconds', { min: -2208988800, max: 4102444800, fallback: undefined });
    if (seconds === undefined) throw bad('unix_seconds must be an integer');
    ms = seconds * 1000;
    input = 'unix_seconds';
  } else if (a.iso !== undefined) {
    const s = strArg(a.iso, 'iso', { max: 40 });
    if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) throw bad('iso must be an ISO 8601 date or datetime like 2026-12-17T05:00:00Z');
    const [y, mo, d] = s.slice(0, 10).split('-').map(Number);
    const check = new Date(Date.UTC(y, mo - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) throw bad('iso is not a real date');
    const withTime = s.includes('T') || s.includes(' ') ? s.replace(' ', 'T') : `${s}T00:00:00`;
    // No offset means UTC here, never the server's local zone.
    ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(withTime) ? withTime : `${withTime}Z`);
    if (!Number.isFinite(ms)) throw bad('iso is not a real date');
    input = 'iso';
  } else ms = deps.now ?? Date.now();
  const date = new Date(ms);
  const out = {
    input, utc: date.toISOString(),
    unix_seconds: Math.floor(ms / 1000), unix_milliseconds: ms,
    weekday_utc: WEEKDAYS[date.getUTCDay()],
  };
  if (a.timezone !== undefined) {
    const tz = strArg(a.timezone, 'timezone', { max: 64 });
    let formatted;
    try {
      formatted = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'shortOffset',
      }).format(date);
    } catch { throw bad(`timezone must be an IANA name like Europe/London or America/New_York, not "${tz.slice(0, 40)}"`); }
    out.timezone = tz;
    out.in_timezone = formatted;
  }
  out.note = 'Server clock for "now". An ISO input without an offset is read as UTC, never as the server\'s local zone.';
  return out;
}

/* Daily reference FX: Frankfurter (ECB and other central banks), no key.
 * Cached an hour per pair per instance — the rates move once a day, and the
 * provider asks clients to cache. A 429 stops the call; nothing retries. */
const fxCache = new Map();
export function _resetFxCache() { fxCache.clear(); }

export async function fxConvert(args = {}, deps = {}) {
  const a = strictObject(args, ['amount', 'from', 'to']);
  const amount = typeof a.amount === 'string' && /^\d+(\.\d+)?$/.test(a.amount.trim()) ? Number(a.amount) : a.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 1e12) throw bad('amount must be a number above 0 and at most 1e12');
  const code = (v, name) => {
    const s = strArg(v, name, { max: 3 }).toUpperCase();
    if (!/^[A-Z]{3}$/.test(s)) throw bad(`${name} must be a 3-letter currency code like USD, EUR or IDR`);
    return s;
  };
  const from = code(a.from, 'from');
  const to = code(a.to, 'to');
  const note = 'Daily central-bank reference rate from Frankfurter, not a live market or exchange quote: nobody will trade with you at exactly this number, and the rate date can be the last working day.';
  if (from === to) return { amount, from, to, rate: 1, converted: amount, rate_date: null, source: 'same currency', note };
  const now = deps.now ?? Date.now();
  const key = `${from}/${to}`;
  let hit = fxCache.get(key);
  if (!hit || hit.until <= now) {
    let r;
    try {
      r = await fetchJson(`https://api.frankfurter.dev/v1/latest?base=${from}&symbols=${to}`, {
        fetchFn: deps.fetchFn, timeoutMs: 8000, maxBytes: 64 * 1024,
      });
    } catch { throw upstreamErr('Frankfurter'); }
    if (r.status === 429) throw upstreamRateLimited('Frankfurter');
    if (r.status === 404 || r.status === 422) throw toolErr(422, 'unknown_currency', `Frankfurter has no daily reference rate for ${from} to ${to}. Fiat codes only; crypto prices are velta_token_price.`);
    const rate = r.json?.rates?.[to];
    if (!r.ok || typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) throw upstreamErr('Frankfurter');
    hit = { rate, date: r.json.date ?? null, until: now + 60 * 60 * 1000, fetched_at: iso(now) };
    if (fxCache.size >= 500) fxCache.clear();
    fxCache.set(key, hit);
  }
  return {
    amount, from, to, rate: hit.rate,
    converted: +(amount * hit.rate).toFixed(6),
    rate_date: hit.date, fetched_at: hit.fetched_at,
    source: 'Frankfurter daily reference rates', note,
  };
}

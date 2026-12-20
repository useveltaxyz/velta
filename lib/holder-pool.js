// Daily $VELTA holder credits: an equal share of a pool Velta funds.
//
// Each UTC day, a pool of model credits (VELTA_HOLDER_POOL_USD) is split
// equally between the accounts whose linked wallet has held at least
// VELTA_HOLDER_MIN $VELTA through the holding period. The list of eligible
// accounts is fixed at the first claim of the day; each of them may claim
// its share once that day, after a fresh balance check. Unclaimed shares
// are not rolled over.
//
// The credits pay for model calls only. They have no cash value, cannot be
// withdrawn or transferred, and are not a share of any revenue: Velta takes
// no fee and has none. Pure config and arithmetic live here; the database
// side is holderPoolStore() in lib/core.js.

const MAX_POOL_USD = 100;

/** Pool size in micro-credits per UTC day; 0 = off. Needs the holder tier and paid models. */
export function holderPoolConfig(env = process.env) {
  const n = Number(String(env?.VELTA_HOLDER_POOL_USD ?? '').trim());
  const on = (k) => /^(1|true|yes|on)$/i.test(String(env?.[k] ?? '').trim());
  const poolMicro = Number.isFinite(n) && n > 0 ? Math.round(Math.min(n, MAX_POOL_USD) * 1e6) : 0;
  const enabled = poolMicro > 0 && on('VELTA_HOLDER_TIER') && on('VELTA_PAID_MODELS') && on('VELTA_UPSTREAM_FUNDED');
  return { enabled, poolMicro: enabled ? poolMicro : 0 };
}

/**
 * Holder reserve: a second daily pool, only for accounts with an active
 * holder tier, used when the general sponsored pool for paid models is used
 * up for the day. Everyone keeps free models and the general pool; holders
 * do not run out when it does. Micro-credits per UTC day; 0 = off. Same
 * switches as the holder pool, and the same cap.
 */
export function holderReserveConfig(env = process.env) {
  const n = Number(String(env?.VELTA_HOLDER_RESERVE_USD ?? '').trim());
  const on = (k) => /^(1|true|yes|on)$/i.test(String(env?.[k] ?? '').trim());
  const micro = Number.isFinite(n) && n > 0 ? Math.round(Math.min(n, MAX_POOL_USD) * 1e6) : 0;
  const enabled = micro > 0 && on('VELTA_HOLDER_TIER') && on('VELTA_PAID_MODELS') && on('VELTA_UPSTREAM_FUNDED');
  return { enabled, reserveMicro: enabled ? micro : 0 };
}

/** Equal share for `eligible` accounts; never more than the pool in total. */
export function equalShare(poolMicro, eligible) {
  const n = Number(eligible);
  if (!Number.isSafeInteger(n) || n <= 0 || poolMicro <= 0) return 0;
  return Math.floor(poolMicro / n);
}

/** UTC midnight that starts the day containing `t`, as a Date. */
export const poolDay = (t = Date.now()) => new Date(Math.floor(new Date(t).getTime() / 86400000) * 86400000);

export const HOLDER_POOL_NOTE = 'Daily holder credits are an equal share of a pool Velta funds, for model calls only. '
  + 'They have no cash value, cannot be withdrawn or transferred, and are not a share of revenue: Velta takes no fee.';

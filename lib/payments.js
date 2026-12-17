// Velta payments ledger — HARD DISABLED, not wired to any route, database,
// wallet, deposit address or payment rail.
//
// What this is: reviewed-in-advance, pure double-entry money logic plus an
// in-memory test harness, so the rules (conservation, idempotency, overspend
// guards, reservation/settlement/refund, Velta Pay transfers, marketplace
// fee split / earnings hold / payout queue) are proven by unit tests before
// any account system exists.
//
// What this is NOT: a live payment system. Item 1 (Neon database, Google
// OAuth, operator email, funded OpenRouter key) has not been chosen, so there
// are no server accounts or balances to attach this to. The in-memory version
// proves arithmetic and single-process atomicity (every operation here is
// synchronous, so it cannot interleave inside one Node instance); it does NOT
// prove concurrency across server instances. That is the job of the row-
// locking Postgres functions sketched in lib/payments-schema.sql, which have
// never been executed against a database. See PAYMENTS.md for the exact
// dependency list and the safe activation order.
//
// No environment variable can turn this on. `enabled: true` exists only so
// unit tests can exercise the logic in memory; app code must use the default
// disabled instance exported at the bottom.
//
// Amounts are integer micro-USD (1 USD = 1_000_000), matching lib/core.js
// and USDG's 6 decimals (1 USDG atomic unit = 1 micro). Floats never touch
// money here.
export const PAYMENTS_ENABLED = false;

function err(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
const id = (v, n) => { if (typeof v !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(v)) throw err(400, 'invalid', `bad ${n}`); return v; };
const positive = (v, n = 'amountMicro') => {
  if (!Number.isSafeInteger(v) || v <= 0) throw err(400, 'invalid', `${n} must be a positive safe integer (micro-USD)`);
  return v;
};
const idemKey = (v) => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9._:-]{8,200}$/.test(v)) throw err(400, 'bad_idempotency_key', 'idempotency key must be 8 to 200 safe characters');
  return v;
};

// Account naming. Every account except external:* must stay >= 0 at all
// times; external:* is the contra side of the outside world (deposits make
// it negative, payouts positive) so the whole journal always sums to zero.
export const accounts = {
  available: (u) => `user:${u}:available`,
  held: (u) => `user:${u}:held`,
  payablePending: (u) => `user:${u}:payable_pending`,
  payable: (u) => `user:${u}:payable`,
  payoutPending: (u) => `user:${u}:payout_pending`,
  operatorRevenue: 'operator:revenue',
  externalDeposits: 'external:deposits',
  externalPayouts: 'external:payouts',
};

export function createPayments({
  enabled = PAYMENTS_ENABLED,
  feeBps = 0, // Velta takes no fee, ever (febri, 2026-12-17)
  maxTransferMicro = 100_000_000, // $100 placeholder cap, not a decided policy
  minPayoutMicro = 1_000_000, // $1 placeholder minimum, not a decided policy
  now = () => Date.now(),
} = {}) {
  if (feeBps !== 0) throw err(400, 'invalid', 'Velta takes no fee: feeBps must be 0');
  positive(maxTransferMicro, 'maxTransferMicro'); positive(minPayoutMicro, 'minPayoutMicro');

  const balances = new Map();       // account -> micro
  const journal = [];               // {seq, kind, ref, at, entries:[{account, amountMicro}]}
  const idempotency = new Map();    // `${scope}\n${key}` -> {fingerprint, result}
  const reservations = new Map();
  const sales = new Map();
  const payouts = new Map();
  let seq = 0;

  const gate = () => { if (!enabled) throw err(403, 'payments_disabled', 'Velta payments are disabled'); };
  const bal = (a) => balances.get(a) || 0;

  // The only way money moves. Validates the whole entry set BEFORE applying
  // any of it: entries must sum to exactly zero, and no non-external account
  // may end negative. A rejected posting changes nothing.
  function post(kind, ref, entries) {
    const clean = entries.filter((e) => e.amountMicro !== 0);
    if (clean.length < 2) throw err(400, 'invalid_journal', 'a journal transaction needs at least two non-zero entries');
    for (const e of clean) {
      if (typeof e.account !== 'string' || !e.account) throw err(400, 'invalid_journal', 'bad account');
      if (!Number.isSafeInteger(e.amountMicro)) throw err(400, 'invalid_journal', 'amounts must be safe integers');
    }
    if (new Set(clean.map((e) => e.account)).size !== clean.length) throw err(400, 'invalid_journal', 'duplicate account in one transaction');
    const total = clean.reduce((s, e) => s + e.amountMicro, 0);
    if (total !== 0) throw err(500, 'unbalanced_journal', `journal entries sum to ${total}, not zero`);
    for (const e of clean) {
      const next = bal(e.account) + e.amountMicro;
      if (!Number.isSafeInteger(next)) throw err(400, 'invalid_journal', 'balance would leave safe-integer range');
      if (next < 0 && !e.account.startsWith('external:')) {
        throw err(402, 'insufficient_balance', `insufficient balance in ${e.account}`);
      }
    }
    for (const e of clean) balances.set(e.account, bal(e.account) + e.amountMicro);
    const tx = { seq: ++seq, kind, ref, at: now(), entries: clean.map((e) => ({ ...e })) };
    journal.push(tx);
    return tx;
  }

  // Idempotency: same scope+key+parameters replays the stored result without
  // moving money again; same key with different parameters is a 409. Only a
  // successful operation is stored, so a failed attempt (e.g. insufficient
  // balance) may be retried with the same key after the cause is fixed.
  function idempotent(scope, key, params, fn) {
    idemKey(key);
    const mapKey = `${scope}\n${key}`;
    const fingerprint = JSON.stringify(params, Object.keys(params).sort());
    const seen = idempotency.get(mapKey);
    if (seen) {
      if (seen.fingerprint !== fingerprint) throw err(409, 'idempotency_conflict', 'idempotency key already used with different parameters');
      return { ...seen.result, replayed: true };
    }
    const result = fn();
    idempotency.set(mapKey, { fingerprint, result });
    return { ...result, replayed: false };
  }

  return {
    enabled, feeBps,
    balanceOf: bal,
    journal: () => journal.map((t) => ({ ...t, entries: t.entries.map((e) => ({ ...e })) })),
    balancesOf(userId) {
      id(userId, 'user id');
      return {
        availableMicro: bal(accounts.available(userId)),
        heldMicro: bal(accounts.held(userId)),
        payablePendingMicro: bal(accounts.payablePending(userId)),
        payableMicro: bal(accounts.payable(userId)),
        payoutPendingMicro: bal(accounts.payoutPending(userId)),
      };
    },
    reservation: (reservationId) => (reservations.get(reservationId) ? { ...reservations.get(reservationId) } : null),
    sale: (saleId) => (sales.get(saleId) ? { ...sales.get(saleId) } : null),
    payoutQueue: () => [...payouts.values()].filter((p) => p.status === 'queued').map((p) => ({ ...p })),

    // Recompute everything from the journal alone. This is the audit check a
    // real deployment would run on a schedule and alert on.
    verifyLedger() {
      const recomputed = new Map();
      for (const tx of journal) {
        const total = tx.entries.reduce((s, e) => s + e.amountMicro, 0);
        if (total !== 0) return { ok: false, reason: `transaction ${tx.seq} sums to ${total}` };
        for (const e of tx.entries) recomputed.set(e.account, (recomputed.get(e.account) || 0) + e.amountMicro);
      }
      for (const [account, value] of recomputed) {
        if (bal(account) !== value) return { ok: false, reason: `balance mismatch for ${account}` };
        if (value < 0 && !account.startsWith('external:')) return { ok: false, reason: `negative balance for ${account}` };
      }
      const grandTotal = [...recomputed.values()].reduce((s, v) => s + v, 0);
      if (grandTotal !== 0) return { ok: false, reason: `ledger grand total is ${grandTotal}, not zero` };
      return { ok: true, transactions: journal.length, accounts: recomputed.size };
    },

    // Credit a deposit that lib/payments-deposits.js has already judged
    // creditable (confirmations + canonical block hash). sourceRef must name
    // the on-chain event (chain:txHash:logIndex) so a credit can always be
    // traced back; the idempotency key should be derived from it.
    creditConfirmedDeposit({ userId, amountMicro, sourceRef, idempotencyKey }) {
      gate(); id(userId, 'user id'); positive(amountMicro);
      if (typeof sourceRef !== 'string' || sourceRef.length < 8 || sourceRef.length > 200) throw err(400, 'invalid', 'sourceRef must name the on-chain event');
      return idempotent(`deposit:${userId}`, idempotencyKey, { userId, amountMicro, sourceRef }, () => {
        post('deposit_credit', sourceRef, [
          { account: accounts.externalDeposits, amountMicro: -amountMicro },
          { account: accounts.available(userId), amountMicro },
        ]);
        return { status: 'credited', userId, amountMicro, sourceRef, availableMicro: bal(accounts.available(userId)) };
      });
    },

    // --- Reservation -> settlement / refund (metered model calls) ---
    reserve({ userId, amountMicro, idempotencyKey, purpose = 'completion' }) {
      gate(); id(userId, 'user id'); positive(amountMicro); id(purpose, 'purpose');
      return idempotent(`reserve:${userId}`, idempotencyKey, { userId, amountMicro, purpose }, () => {
        if (bal(accounts.available(userId)) < amountMicro) throw err(402, 'insufficient_balance', 'insufficient available balance');
        const reservationId = `res_${seq + 1}_${idempotencyKey}`.slice(0, 160);
        post('reserve', reservationId, [
          { account: accounts.available(userId), amountMicro: -amountMicro },
          { account: accounts.held(userId), amountMicro },
        ]);
        const r = { id: reservationId, userId, amountMicro, purpose, status: 'held', createdAt: now(), actualMicro: null };
        reservations.set(reservationId, r);
        return { ...r };
      });
    },

    // Settle at the actual cost (never above the hold); the excess returns to
    // the user in the same journal transaction. Re-settling with the same
    // actual amount replays; a different amount, or settling a refunded
    // hold, is a 409 — a hold has exactly one terminal outcome.
    settleReservation({ reservationId, actualMicro }) {
      gate();
      const r = reservations.get(reservationId);
      if (!r) throw err(404, 'not_found', 'unknown reservation');
      if (!Number.isSafeInteger(actualMicro) || actualMicro < 0) throw err(400, 'invalid', 'actualMicro must be a non-negative safe integer');
      if (r.status === 'settled') {
        if (r.actualMicro !== actualMicro) throw err(409, 'already_settled', 'reservation already settled at a different amount');
        return { ...r, replayed: true };
      }
      if (r.status !== 'held') throw err(409, 'not_held', `reservation is ${r.status}`);
      if (actualMicro > r.amountMicro) throw err(400, 'exceeds_hold', 'actual cost exceeds the reserved hold; refusing to overcharge');
      // post() drops zero entries, so actual = 0 and actual = hold both
      // reduce to a valid two-entry transaction.
      post('settle', r.id, [
        { account: accounts.held(r.userId), amountMicro: -r.amountMicro },
        { account: accounts.available(r.userId), amountMicro: r.amountMicro - actualMicro },
        { account: accounts.operatorRevenue, amountMicro: actualMicro },
      ]);
      r.status = 'settled'; r.actualMicro = actualMicro;
      return { ...r, refundedMicro: r.amountMicro - actualMicro, replayed: false };
    },

    releaseReservation({ reservationId, reason = 'released' }) {
      gate(); id(reason, 'reason');
      const r = reservations.get(reservationId);
      if (!r) throw err(404, 'not_found', 'unknown reservation');
      if (r.status === 'refunded') return { ...r, replayed: true };
      if (r.status !== 'held') throw err(409, 'not_held', `reservation is ${r.status}`);
      post('release', r.id, [
        { account: accounts.held(r.userId), amountMicro: -r.amountMicro },
        { account: accounts.available(r.userId), amountMicro: r.amountMicro },
      ]);
      r.status = 'refunded'; r.reason = reason;
      return { ...r, replayed: false };
    },

    // Holds must not strand user money forever if a process dies mid-call.
    expireReservations({ ttlMs = 15 * 60 * 1000, at = now() } = {}) {
      gate(); positive(ttlMs, 'ttlMs');
      const expired = [];
      for (const r of reservations.values()) {
        if (r.status === 'held' && at - r.createdAt >= ttlMs) {
          this.releaseReservation({ reservationId: r.id, reason: 'expired_hold' });
          expired.push(r.id);
        }
      }
      return expired;
    },

    // --- Velta Pay: transfer between two Velta accounts ---
    // Internal ledger move only; no chain, no card. Self-transfer, over-cap
    // and insufficient-balance transfers move nothing.
    transfer({ fromUserId, toUserId, amountMicro, idempotencyKey }) {
      gate(); id(fromUserId, 'sender id'); id(toUserId, 'recipient id'); positive(amountMicro);
      if (fromUserId === toUserId) throw err(400, 'self_transfer', 'cannot transfer to yourself');
      if (amountMicro > maxTransferMicro) throw err(400, 'over_limit', `transfer exceeds the per-transfer cap of ${maxTransferMicro} micro`);
      return idempotent(`transfer:${fromUserId}`, idempotencyKey, { fromUserId, toUserId, amountMicro }, () => {
        if (bal(accounts.available(fromUserId)) < amountMicro) throw err(402, 'insufficient_balance', 'insufficient available balance');
        const tx = post('velta_pay', `pay:${fromUserId}:${idempotencyKey}`, [
          { account: accounts.available(fromUserId), amountMicro: -amountMicro },
          { account: accounts.available(toUserId), amountMicro },
        ]);
        return { status: 'sent', fromUserId, toUserId, amountMicro, journalSeq: tx.seq };
      });
    },

    // --- Marketplace money: fee split, earnings hold, payout queue ---
    // lib/marketplace.js owns listings/calls; in a real system it would call
    // this instead of keeping its own balances, so there is one ledger.
    // Earnings land in payable_pending until the hold matures (refund /
    // chargeback window), then releaseMaturedEarnings moves them to payable.
    marketplaceSale({ buyerId, sellerId, listingId, priceMicro, idempotencyKey, holdMs = 0 }) {
      gate(); id(buyerId, 'buyer id'); id(sellerId, 'seller id'); id(listingId, 'listing id'); positive(priceMicro, 'priceMicro');
      if (!Number.isSafeInteger(holdMs) || holdMs < 0) throw err(400, 'invalid', 'holdMs must be a non-negative integer');
      if (buyerId === sellerId) throw err(400, 'self_purchase', 'a seller cannot buy their own listing');
      return idempotent(`sale:${buyerId}`, idempotencyKey, { buyerId, sellerId, listingId, priceMicro, holdMs }, () => {
        if (bal(accounts.available(buyerId)) < priceMicro) throw err(402, 'insufficient_balance', 'insufficient available balance');
        const feeMicro = Math.floor(priceMicro * feeBps / 10000); // floor: dust stays with the seller
        const sellerMicro = priceMicro - feeMicro;
        const saleId = `sale_${seq + 1}_${idempotencyKey}`.slice(0, 160);
        const sellerAccount = holdMs > 0 ? accounts.payablePending(sellerId) : accounts.payable(sellerId);
        post('marketplace_sale', saleId, [
          { account: accounts.available(buyerId), amountMicro: -priceMicro },
          { account: sellerAccount, amountMicro: sellerMicro },
          { account: accounts.operatorRevenue, amountMicro: feeMicro },
        ]);
        const s = {
          id: saleId, buyerId, sellerId, listingId, priceMicro, feeMicro, sellerMicro,
          status: holdMs > 0 ? 'pending' : 'payable', maturesAt: now() + holdMs,
        };
        sales.set(saleId, s);
        return { ...s };
      });
    },

    releaseMaturedEarnings({ at = now() } = {}) {
      gate();
      const released = [];
      for (const s of sales.values()) {
        if (s.status === 'pending' && at >= s.maturesAt) {
          post('earnings_matured', s.id, [
            { account: accounts.payablePending(s.sellerId), amountMicro: -s.sellerMicro },
            { account: accounts.payable(s.sellerId), amountMicro: s.sellerMicro },
          ]);
          s.status = 'payable'; released.push(s.id);
        }
      }
      return released;
    },

    // Full refund, fee included. Fail-closed: if the seller's payable no
    // longer covers their share (payout already queued or sent), this throws
    // for manual handling instead of inventing money or going negative.
    refundMarketplaceSale({ saleId }) {
      gate();
      const s = sales.get(saleId);
      if (!s) throw err(404, 'not_found', 'unknown sale');
      if (s.status === 'refunded') return { ...s, replayed: true };
      const sellerAccount = s.status === 'pending' ? accounts.payablePending(s.sellerId) : accounts.payable(s.sellerId);
      if (bal(sellerAccount) < s.sellerMicro || bal(accounts.operatorRevenue) < s.feeMicro) {
        throw err(409, 'refund_blocked', 'seller share or fee no longer available (payout queued/sent); manual review required');
      }
      post('marketplace_refund', s.id, [
        { account: sellerAccount, amountMicro: -s.sellerMicro },
        { account: accounts.operatorRevenue, amountMicro: -s.feeMicro },
        { account: accounts.available(s.buyerId), amountMicro: s.priceMicro },
      ]);
      s.status = 'refunded';
      return { ...s, replayed: false };
    },

    // Payouts are a queue for a human operator, never an automatic send.
    // Requesting one only earmarks ledger money; destinationRef is an opaque
    // reference to a destination the operator verified elsewhere — this
    // module stores no wallet addresses and sends nothing.
    requestPayout({ sellerId, amountMicro, idempotencyKey, destinationRef }) {
      gate(); id(sellerId, 'seller id'); positive(amountMicro); id(destinationRef, 'destination ref');
      if (amountMicro < minPayoutMicro) throw err(400, 'below_minimum', `payout is below the minimum of ${minPayoutMicro} micro`);
      return idempotent(`payout:${sellerId}`, idempotencyKey, { sellerId, amountMicro, destinationRef }, () => {
        if (bal(accounts.payable(sellerId)) < amountMicro) throw err(402, 'insufficient_balance', 'insufficient payable balance');
        const payoutId = `po_${seq + 1}_${idempotencyKey}`.slice(0, 160);
        post('payout_queued', payoutId, [
          { account: accounts.payable(sellerId), amountMicro: -amountMicro },
          { account: accounts.payoutPending(sellerId), amountMicro },
        ]);
        const p = { id: payoutId, sellerId, amountMicro, destinationRef, status: 'queued', createdAt: now(), externalRef: null };
        payouts.set(payoutId, p);
        return { ...p };
      });
    },

    cancelPayout({ payoutId }) {
      gate();
      const p = payouts.get(payoutId);
      if (!p) throw err(404, 'not_found', 'unknown payout');
      if (p.status === 'cancelled') return { ...p, replayed: true };
      if (p.status !== 'queued') throw err(409, 'not_queued', `payout is ${p.status}`);
      post('payout_cancelled', p.id, [
        { account: accounts.payoutPending(p.sellerId), amountMicro: -p.amountMicro },
        { account: accounts.payable(p.sellerId), amountMicro: p.amountMicro },
      ]);
      p.status = 'cancelled';
      return { ...p, replayed: false };
    },

    // Records that the operator already sent a queued payout outside this
    // system (externalRef = e.g. the transaction hash they provide). This
    // function cannot send anything; without an external reference it refuses.
    recordPayoutSentByOperator({ payoutId, externalRef }) {
      gate();
      const p = payouts.get(payoutId);
      if (!p) throw err(404, 'not_found', 'unknown payout');
      if (typeof externalRef !== 'string' || externalRef.length < 8 || externalRef.length > 200) throw err(400, 'invalid', 'externalRef (e.g. tx hash) is required');
      if (p.status === 'sent') {
        if (p.externalRef !== externalRef) throw err(409, 'already_sent', 'payout already recorded with a different external reference');
        return { ...p, replayed: true };
      }
      if (p.status !== 'queued') throw err(409, 'not_queued', `payout is ${p.status}`);
      post('payout_sent', p.id, [
        { account: accounts.payoutPending(p.sellerId), amountMicro: -p.amountMicro },
        { account: accounts.externalPayouts, amountMicro: p.amountMicro },
      ]);
      p.status = 'sent'; p.externalRef = externalRef;
      return { ...p, replayed: false };
    },
  };
}

// The only instance app code may import: disabled.
export const payments = createPayments();

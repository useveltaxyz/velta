// Velta tool / agent marketplace — HARD DISABLED, not wired to any route,
// database, wallet or payment rail. This file is reviewed-in-advance logic
// plus an in-memory test harness, so the money rules can be tested before
// anyone decides whether a marketplace should exist at all.
//
// Enabling it for real would need, at minimum: a legal/operator review
// (selling third-party tool calls and holding seller balances is a different
// business from public credits), the SQL below implemented as
// row-locking Postgres functions like lib/core.js (the in-memory version
// here proves arithmetic, NOT concurrency across server instances), seller
// identity/payout rules, content and abuse review of listings, and the operator's
// explicit order. No environment variable can turn this on.
export const MARKETPLACE_ENABLED = false;

// Reference schema only. Nothing executes this string.
export const MARKETPLACE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS marketplace_listings(
  id TEXT PRIMARY KEY, seller_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('tool','agent')),
  title TEXT NOT NULL, price_micro BIGINT NOT NULL CHECK(price_micro > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS marketplace_calls(
  id TEXT PRIMARY KEY, buyer_id TEXT NOT NULL, listing_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL, price_micro BIGINT NOT NULL, fee_micro BIGINT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('held','settled','refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(buyer_id, idempotency_key));
-- Real implementation must reserve, settle and refund inside Postgres
-- functions that lock the buyer, seller and operator rows in a fixed order,
-- exactly as velta_reserve/velta_settle/velta_release do in lib/core.js.
`;

function err(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
const id = (v, n) => { if (typeof v !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(v)) throw err(400, 'invalid', `bad ${n}`); return v; };

// `enabled` exists only so unit tests can exercise the logic in memory.
// Callers in the app must use the default, which is the hard-disabled flag.
export function createMarketplace({ enabled = MARKETPLACE_ENABLED, operatorId, feeBps = 0 } = {}) {
  if (feeBps !== 0) throw err(400, 'invalid', 'Velta takes no fee: feeBps must be 0');
  const balances = new Map(); const listings = new Map(); const calls = new Map(); const inflight = new Map();
  const ledger = [];
  const gate = () => { if (!enabled) throw err(403, 'marketplace_disabled', 'The Velta marketplace is disabled'); };
  const bal = (a) => balances.get(a) || 0;
  const move = (account, amount, kind, ref) => { balances.set(account, bal(account) + amount); ledger.push({ account, amount, kind, ref }); };

  return {
    enabled, feeBps, ledger,
    balanceOf: bal,
    listing: (listingId) => listings.get(listingId) || null,

    // Test-harness seeding only; a real system reads the existing ledger and
    // never mints balance from a marketplace module.
    seedBalance(account, micro) {
      gate(); id(account, 'account');
      if (!Number.isSafeInteger(micro) || micro <= 0) throw err(400, 'invalid', 'micro must be a positive integer');
      move(account, micro, 'test_seed', null);
    },

    createListing({ id: listingId, sellerId, kind = 'tool', title, priceMicro }) {
      gate(); id(listingId, 'listing id'); id(sellerId, 'seller id');
      if (!['tool', 'agent'].includes(kind)) throw err(400, 'invalid', "kind must be 'tool' or 'agent'");
      if (typeof title !== 'string' || !title.trim() || title.length > 160) throw err(400, 'invalid', 'bad title');
      if (!Number.isSafeInteger(priceMicro) || priceMicro <= 0) throw err(400, 'invalid', 'priceMicro must be a positive integer');
      if (listings.has(listingId)) throw err(409, 'duplicate_listing', 'listing id already exists');
      const l = { id: listingId, sellerId, kind, title: title.trim(), priceMicro, status: 'active' };
      listings.set(listingId, l); return { ...l };
    },

    setListingStatus(listingId, sellerId, status) {
      gate();
      const l = listings.get(listingId);
      if (!l) throw err(404, 'not_found', 'unknown listing');
      if (l.sellerId !== sellerId) throw err(403, 'not_seller', 'only the seller can change a listing');
      if (!['active', 'paused'].includes(status)) throw err(400, 'invalid', 'bad status');
      l.status = status; return { ...l };
    },

    // Per-call payment: charge first, run the tool, then either split
    // price = seller + operator fee, or refund the buyer in full. The
    // idempotency key is scoped to the buyer; a replay never re-charges and
    // never re-runs the tool, and reusing a key for another listing is 409.
    async callTool({ buyerId, listingId, idempotencyKey, execute }) {
      gate(); id(buyerId, 'buyer id'); id(listingId, 'listing id');
      if (!operatorId) throw err(503, 'not_configured', 'operator account is not configured');
      if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,200}$/.test(idempotencyKey)) throw err(400, 'bad_idempotency_key', 'idempotency key must be 8 to 200 safe characters');
      if (typeof execute !== 'function') throw err(400, 'invalid', 'execute function required');
      const key = `${buyerId}\n${idempotencyKey}`;
      const seen = calls.get(key);
      if (seen) {
        if (seen.listingId !== listingId) throw err(409, 'idempotency_conflict', 'idempotency key already used for another listing');
        return { ...seen, replayed: true };
      }
      const flying = inflight.get(key);
      if (flying) {
        if (flying.listingId !== listingId) throw err(409, 'idempotency_conflict', 'idempotency key already used for another listing');
        return flying.promise; // concurrent duplicate joins the first call
      }

      const run = (async () => {
        const l = listings.get(listingId);
        if (!l) throw err(404, 'not_found', 'unknown listing');
        if (l.status !== 'active') throw err(409, 'listing_paused', 'listing is paused');
        if (l.sellerId === buyerId) throw err(400, 'self_purchase', 'a seller cannot buy their own listing');
        if (bal(buyerId) < l.priceMicro) throw err(402, 'insufficient_balance', 'insufficient balance');
        const feeMicro = Math.floor(l.priceMicro * feeBps / 10000); // floor: rounding dust stays with the seller
        const ref = `mkt:${buyerId}:${idempotencyKey}`;
        move(buyerId, -l.priceMicro, 'marketplace_hold', ref);
        let record;
        try {
          const result = await execute();
          move(l.sellerId, l.priceMicro - feeMicro, 'marketplace_sale', ref);
          if (feeMicro) move(operatorId, feeMicro, 'marketplace_fee', ref);
          record = { status: 'settled', listingId, buyerId, sellerId: l.sellerId, priceMicro: l.priceMicro, feeMicro, result, replayed: false };
        } catch {
          move(buyerId, l.priceMicro, 'marketplace_refund', ref); // full refund, no fee on failure
          record = { status: 'refunded', listingId, buyerId, sellerId: l.sellerId, priceMicro: l.priceMicro, feeMicro: 0, error: 'tool_failed', replayed: false };
        }
        calls.set(key, record);
        return { ...record };
      })();
      inflight.set(key, { listingId, promise: run });
      try { return await run; } finally { inflight.delete(key); }
    },
  };
}

// The only instance app code may import: disabled.
export const marketplace = createMarketplace();

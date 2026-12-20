// Velta account schema and money functions — the single source of truth.
//
// lib/core.js runs these statements (idempotently) on first database use;
// lib/accounts-schema.sql is the same text for reading or applying by hand,
// and tests/accounts.test.js fails if the two drift apart.
//
// Design rules:
// - All money is integer micro-credits (1,000,000 = $1 of credits).
//   No float ever touches a balance.
// - Reservation, settlement, refund, budget moves and agent closing are
//   database functions: row locks, every cap check and every balance change
//   commit or roll back together. The HTTP layer never does
//   check-then-charge arithmetic, so concurrent calls cannot overspend a
//   balance, a key cap, an agent cap or the account daily cap.
// - Lock order everywhere: reservation, then API key, then agents from leaf
//   to root, then the user row. One order = no lock cycles between the
//   money functions.
// - A sub-agent's budget is carved out of its parent's budget (funding a
//   sub-agent never touches the account balance), and its spend counts
//   against the daily cap of every ancestor and of the account. Pausing any
//   ancestor pauses the whole subtree.
// - No foreign keys on purpose: ledger rows and receipts must outlive the
//   agents and keys they describe. Ownership is checked inside the
//   functions (every row is matched against the owning user id).
// - API keys and session tokens are stored only as sha256 hashes.

export const ACCOUNTS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users(
    id TEXT PRIMARY KEY, email TEXT, name TEXT, picture TEXT,
    balance BIGINT NOT NULL DEFAULT 0, wallet TEXT, wallet_nonce TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS agents(
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL,
    num INT UNIQUE NOT NULL, budget BIGINT NOT NULL DEFAULT 0,
    daily_cap BIGINT NOT NULL DEFAULT 0, per_pay BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active', spent BIGINT NOT NULL DEFAULT 0,
    earned BIGINT NOT NULL DEFAULT 0, receipts INT NOT NULL DEFAULT 0,
    public BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS api_keys(
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, agent_id TEXT,
    name TEXT NOT NULL, prefix TEXT NOT NULL, hash TEXT UNIQUE NOT NULL,
    cap BIGINT, spent BIGINT NOT NULL DEFAULT 0, calls INT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active', last_used TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS ledger(
    id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL, agent_id TEXT,
    kind TEXT NOT NULL, description TEXT NOT NULL, amount BIGINT NOT NULL,
    ref TEXT UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS receipts(
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, agent_id TEXT, key_id TEXT,
    model TEXT NOT NULL, tier TEXT, tokens_in INT, tokens_out INT,
    cost BIGINT NOT NULL, prompt_hash TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS reservations(
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, agent_id TEXT, key_id TEXT NOT NULL,
    amount BIGINT NOT NULL CHECK(amount >= 0), status TEXT NOT NULL DEFAULT 'held',
    prompt_hash TEXT NOT NULL, request_hash TEXT NOT NULL, idempotency_hash TEXT UNIQUE,
    receipt_id TEXT, reason TEXT, reserved_date DATE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS rate_limits(
    bucket TEXT NOT NULL, window_start TIMESTAMPTZ NOT NULL,
    count INT NOT NULL DEFAULT 0, PRIMARY KEY(bucket, window_start))`,
  // Server-side sessions: sha256(token) only, expiring and revocable, so
  // sign-out works immediately instead of waiting out a signed cookie.
  `CREATE TABLE IF NOT EXISTS sessions(
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL, last_seen_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ)`,

  // Vault billing journal + x402 nonce store (gap 2/3, operator test mode
  // only; lib/vault-billing.js). The journal row is written BEFORE any
  // chain step and is the idempotency/reconciliation record for a callId;
  // x402 nonces are consumed atomically so a proof can never settle twice
  // across instances. No public billing/top-up reads these tables.
  `CREATE TABLE IF NOT EXISTS vault_billing_journal(
    call_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, wallet TEXT NOT NULL,
    key_id TEXT NOT NULL, estimate_micro BIGINT NOT NULL CHECK(estimate_micro > 0),
    actual_micro BIGINT, charged_micro BIGINT,
    status TEXT NOT NULL DEFAULT 'begun'
      CHECK(status IN ('begun','precharged','settled','refunded','failed')),
    simulated BOOLEAN NOT NULL DEFAULT true, receipt JSONB, reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS x402_nonces(
    payer TEXT NOT NULL, nonce TEXT NOT NULL, amount_micro BIGINT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY(payer, nonce))`,
  `CREATE INDEX IF NOT EXISTS vault_billing_journal_wallet
     ON vault_billing_journal(wallet, created_at DESC)`,

  // Columns added after the first account schema. ADD COLUMN IF NOT
  // EXISTS keeps a fresh database and an older one identical.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS daily_date DATE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS daily_used BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE agents ADD COLUMN IF NOT EXISTS daily_date DATE`,
  `ALTER TABLE agents ADD COLUMN IF NOT EXISTS daily_used BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE agents ADD COLUMN IF NOT EXISTS parent_agent_id TEXT`,
  `ALTER TABLE agents ADD COLUMN IF NOT EXISTS depth INT NOT NULL DEFAULT 1`,
  // Per-agent model allowlist (NULL = any callable model). Allowlists on an
  // agent and its ancestors intersect; core.complete applies them before
  // routing, so velta/auto only picks inside them.
  `ALTER TABLE agents ADD COLUMN IF NOT EXISTS allowed_models TEXT[]`,
  // Hourly receipt seals on Robinhood Chain (lib/seal.js). period_end is
  // unique so only one server instance can claim an hour.
  // $VELTA holder tier (lib/holder.js). Read-only wallet link: one wallet per
  // account and one account per wallet; nonces are single-use and expire.
  `CREATE TABLE IF NOT EXISTS holder_wallets(
    user_id TEXT PRIMARY KEY, address TEXT UNIQUE NOT NULL,
    ok BOOLEAN NOT NULL DEFAULT false, ok_since TIMESTAMPTZ, checked_at TIMESTAMPTZ,
    balance TEXT, linked_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS holder_nonces(
    nonce TEXT PRIMARY KEY, user_id TEXT NOT NULL, address TEXT NOT NULL,
    message TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`,
  // Daily $VELTA holder credits (lib/holder-pool.js). One row per UTC day,
  // fixed at the first claim; entitlements list who may claim that day.
  `CREATE TABLE IF NOT EXISTS holder_pool_days(
    day TIMESTAMPTZ PRIMARY KEY, pool BIGINT NOT NULL, eligible INT NOT NULL,
    share BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS holder_pool_entitlements(
    day TIMESTAMPTZ NOT NULL, user_id TEXT NOT NULL, claimed_at TIMESTAMPTZ,
    PRIMARY KEY (day, user_id))`,
  // Tool directory (lib/directory.js). Free listings, no money columns.
  `CREATE TABLE IF NOT EXISTS tool_listings(
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL, description TEXT NOT NULL, endpoint TEXT NOT NULL,
    input_schema JSONB, homepage TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','hidden')),
    hidden_reason TEXT, reports INT NOT NULL DEFAULT 0,
    calls INT NOT NULL DEFAULT 0, last_call_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS tool_listing_reports(
    listing_id TEXT NOT NULL, reporter_id TEXT NOT NULL, reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (listing_id, reporter_id))`,
  `CREATE TABLE IF NOT EXISTS receipt_seals(
    id TEXT PRIMARY KEY, period_end TIMESTAMPTZ NOT NULL UNIQUE,
    receipts INT NOT NULL DEFAULT 0, root TEXT NOT NULL DEFAULT '', chain_id INT NOT NULL,
    status TEXT NOT NULL DEFAULT 'building', tx_hash TEXT, block_number BIGINT,
    attempts INT NOT NULL DEFAULT 0, error TEXT,
    sent_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  // Daily ERC-8004 statements (lib/statements.js). day is unique so only
  // one server instance can claim a day.
  `CREATE TABLE IF NOT EXISTS agent_statements(
    id TEXT PRIMARY KEY, day TIMESTAMPTZ NOT NULL UNIQUE, agent_id TEXT NOT NULL,
    seals INT NOT NULL, receipts INT NOT NULL, cost BIGINT NOT NULL, root TEXT NOT NULL,
    chain_id INT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', tx_hash TEXT, block_number BIGINT,
    attempts INT NOT NULL DEFAULT 0, error TEXT,
    sent_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `ALTER TABLE receipts ADD COLUMN IF NOT EXISTS seal_id TEXT`,
  `CREATE INDEX IF NOT EXISTS receipts_unsealed ON receipts(created_at) WHERE seal_id IS NULL`,
  `CREATE INDEX IF NOT EXISTS receipts_seal ON receipts(seal_id)`,
  `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS reserved BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS daily_cap BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS daily_date DATE`,
  `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS daily_used BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`,
  `ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ`,

  // Backstops: even a buggy caller cannot write a negative balance, an
  // over-deep agent or an unknown status.
  `ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_amount_check`,
  `DO $do$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservations_amount_nonneg') THEN
       ALTER TABLE reservations ADD CONSTRAINT reservations_amount_nonneg CHECK(amount >= 0); END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_balance_nonneg') THEN
       ALTER TABLE users ADD CONSTRAINT users_balance_nonneg CHECK(balance >= 0 AND daily_used >= 0); END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_status_known') THEN
       ALTER TABLE users ADD CONSTRAINT users_status_known CHECK(status IN ('active','paused')); END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_amounts_nonneg') THEN
       ALTER TABLE agents ADD CONSTRAINT agents_amounts_nonneg CHECK(budget >= 0 AND daily_used >= 0 AND daily_cap >= 0 AND spent >= 0); END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_shape_known') THEN
       ALTER TABLE agents ADD CONSTRAINT agents_shape_known CHECK(status IN ('active','paused') AND depth BETWEEN 1 AND 3 AND (depth = 1) = (parent_agent_id IS NULL)); END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_amounts_nonneg') THEN
       ALTER TABLE api_keys ADD CONSTRAINT api_keys_amounts_nonneg CHECK(reserved >= 0 AND spent >= 0 AND daily_used >= 0 AND daily_cap >= 0 AND (cap IS NULL OR cap > 0)); END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_status_known') THEN
       ALTER TABLE api_keys ADD CONSTRAINT api_keys_status_known CHECK(status IN ('active','paused','revoked')); END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservations_status_known') THEN
       ALTER TABLE reservations ADD CONSTRAINT reservations_status_known CHECK(status IN ('held','settled','refunded')); END IF;
   END $do$`,

  `CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS receipts_user ON receipts(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS receipts_loop ON receipts(key_id, prompt_hash, created_at)`,
  `CREATE INDEX IF NOT EXISTS reservations_loop ON reservations(key_id, prompt_hash, created_at)`,
  `CREATE INDEX IF NOT EXISTS reservations_held ON reservations(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS agents_user ON agents(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS agents_parent ON agents(parent_agent_id)`,
  `CREATE INDEX IF NOT EXISTS api_keys_user ON api_keys(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id, expires_at)`,
  `CREATE INDEX IF NOT EXISTS tool_listings_owner ON tool_listings(owner_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS tool_listings_active ON tool_listings(status, calls DESC)`,

  // Lock an agent and every ancestor, leaf first. NULL means the chain is
  // missing, belongs to someone else, cycles, or is deeper than any chain
  // the API can create — all treated as "not found", never guessed at.
  `CREATE OR REPLACE FUNCTION velta_lock_agent_chain(p_agent TEXT, p_user TEXT)
RETURNS TEXT[] LANGUAGE plpgsql AS $fn$
DECLARE chain TEXT[] := '{}'; cur TEXT := p_agent; a agents%ROWTYPE;
BEGIN
  WHILE cur IS NOT NULL LOOP
    IF cur = ANY(chain) OR coalesce(array_length(chain, 1), 0) >= 10 THEN RETURN NULL; END IF;
    SELECT * INTO a FROM agents WHERE id = cur AND user_id = p_user FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    chain := chain || a.id;
    cur := a.parent_agent_id;
  END LOOP;
  RETURN chain;
END $fn$`,

  // The 8-argument first version must go, or CREATE OR REPLACE would leave
  // it behind as an overload without the account cap and loop breaker.
  `DROP FUNCTION IF EXISTS velta_reserve(TEXT,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT)`,

  `CREATE OR REPLACE FUNCTION velta_reserve(
  p_id TEXT, p_user TEXT, p_agent TEXT, p_key TEXT, p_amount BIGINT,
  p_prompt_hash TEXT, p_request_hash TEXT, p_idempotency_hash TEXT,
  p_account_daily_cap BIGINT, p_loop_limit INT
) RETURNS TABLE(result TEXT, existing_status TEXT, request_hash_matches BOOLEAN, existing_receipt TEXT)
LANGUAGE plpgsql AS $fn$
DECLARE
  k api_keys%ROWTYPE; a agents%ROWTYPE; u users%ROWTYPE; x reservations%ROWTYPE;
  today DATE := (now() AT TIME ZONE 'UTC')::date; used BIGINT; chain TEXT[]; loops INT;
BEGIN
  IF p_amount < 0 THEN RETURN QUERY SELECT 'bad_amount', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
  IF p_idempotency_hash IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_hash, 0));
    SELECT * INTO x FROM reservations WHERE idempotency_hash = p_idempotency_hash;
    IF FOUND THEN
      RETURN QUERY SELECT 'duplicate', x.status, x.request_hash = p_request_hash, x.receipt_id; RETURN;
    END IF;
  END IF;

  -- Key: revoked/paused/expired, loop breaker, total cap, daily cap. The
  -- loop count is read under the key row lock, so parallel identical calls
  -- serialize here instead of all passing a check in the HTTP layer.
  SELECT * INTO k FROM api_keys WHERE id = p_key AND user_id = p_user
    AND agent_id IS NOT DISTINCT FROM p_agent FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'not_found', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
  IF k.status = 'revoked' THEN RETURN QUERY SELECT 'key_revoked', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
  IF k.status <> 'active' THEN RETURN QUERY SELECT 'key_paused', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
  IF k.expires_at IS NOT NULL AND k.expires_at <= now() THEN
    RETURN QUERY SELECT 'key_expired', NULL::TEXT, false, NULL::TEXT; RETURN;
  END IF;
  IF p_loop_limit > 0 THEN
    SELECT count(*)::int INTO loops FROM reservations
      WHERE key_id = k.id AND prompt_hash = p_prompt_hash AND status <> 'refunded'
        AND created_at > now() - interval '10 minutes';
    IF loops >= p_loop_limit THEN RETURN QUERY SELECT 'loop_detected', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
  END IF;
  IF k.cap IS NOT NULL AND k.spent + k.reserved + p_amount > k.cap THEN
    RETURN QUERY SELECT 'key_limit_reached', NULL::TEXT, false, NULL::TEXT; RETURN;
  END IF;
  used := CASE WHEN k.daily_date = today THEN k.daily_used ELSE 0 END;
  IF k.daily_cap > 0 AND used + p_amount > k.daily_cap THEN
    RETURN QUERY SELECT 'key_daily_cap_reached', NULL::TEXT, false, NULL::TEXT; RETURN;
  END IF;

  -- Agent chain: every ancestor must be active and have daily room; only
  -- the leaf holds the budget the call is paid from.
  IF p_agent IS NOT NULL THEN
    chain := velta_lock_agent_chain(p_agent, p_user);
    IF chain IS NULL THEN RETURN QUERY SELECT 'not_found', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
    FOR a IN SELECT * FROM agents WHERE id = ANY(chain) LOOP
      IF a.status <> 'active' THEN RETURN QUERY SELECT 'agent_paused', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
      used := CASE WHEN a.daily_date = today THEN a.daily_used ELSE 0 END;
      IF a.daily_cap > 0 AND used + p_amount > a.daily_cap THEN
        RETURN QUERY SELECT 'daily_cap_reached', NULL::TEXT, false, NULL::TEXT; RETURN;
      END IF;
      -- Per-call maximum: the hold (worst-case cost) may not exceed it, for
      -- this agent or any ancestor.
      IF a.per_pay > 0 AND p_amount > a.per_pay THEN
        RETURN QUERY SELECT 'per_call_limit_reached', NULL::TEXT, false, NULL::TEXT; RETURN;
      END IF;
      IF a.id = p_agent AND a.budget < p_amount THEN
        RETURN QUERY SELECT 'insufficient_budget', NULL::TEXT, false, NULL::TEXT; RETURN;
      END IF;
    END LOOP;
  END IF;

  -- Account: pause and the operator's daily cap bind every key and agent.
  SELECT * INTO u FROM users WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'not_found', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
  IF u.status <> 'active' THEN RETURN QUERY SELECT 'account_paused', NULL::TEXT, false, NULL::TEXT; RETURN; END IF;
  used := CASE WHEN u.daily_date = today THEN u.daily_used ELSE 0 END;
  IF p_account_daily_cap > 0 AND used + p_amount > p_account_daily_cap THEN
    RETURN QUERY SELECT 'account_daily_cap_reached', NULL::TEXT, false, NULL::TEXT; RETURN;
  END IF;
  IF p_agent IS NULL AND u.balance < p_amount THEN
    RETURN QUERY SELECT 'insufficient_balance', NULL::TEXT, false, NULL::TEXT; RETURN;
  END IF;

  -- Every check passed under lock; now move the money, all or nothing.
  IF p_agent IS NOT NULL THEN
    UPDATE agents SET budget = budget - p_amount WHERE id = p_agent;
    UPDATE agents SET daily_used = (CASE WHEN daily_date = today THEN daily_used ELSE 0 END) + p_amount,
      daily_date = today WHERE id = ANY(chain);
  ELSE
    UPDATE users SET balance = balance - p_amount WHERE id = u.id;
  END IF;
  UPDATE users SET daily_used = (CASE WHEN daily_date = today THEN daily_used ELSE 0 END) + p_amount,
    daily_date = today WHERE id = u.id;
  UPDATE api_keys SET reserved = reserved + p_amount,
    daily_used = (CASE WHEN daily_date = today THEN daily_used ELSE 0 END) + p_amount,
    daily_date = today WHERE id = k.id;
  INSERT INTO reservations(id,user_id,agent_id,key_id,amount,prompt_hash,request_hash,idempotency_hash,reserved_date)
    VALUES(p_id,p_user,p_agent,p_key,p_amount,p_prompt_hash,p_request_hash,p_idempotency_hash,today);
  RETURN QUERY SELECT 'ok', 'held', true, NULL::TEXT;
END $fn$`,

  // Refund a held reservation in full. Daily counters only unwind when they
  // still describe the day the hold was taken.
  `CREATE OR REPLACE FUNCTION velta_release(p_id TEXT, p_reason TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql AS $fn$
DECLARE x reservations%ROWTYPE; chain TEXT[];
BEGIN
  SELECT * INTO x FROM reservations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR x.status <> 'held' THEN RETURN false; END IF;
  PERFORM 1 FROM api_keys WHERE id = x.key_id FOR UPDATE;
  IF x.agent_id IS NOT NULL THEN chain := velta_lock_agent_chain(x.agent_id, x.user_id); END IF;
  PERFORM 1 FROM users WHERE id = x.user_id FOR UPDATE;
  UPDATE api_keys SET reserved = GREATEST(0, reserved - x.amount),
    daily_used = CASE WHEN daily_date = x.reserved_date THEN GREATEST(0, daily_used - x.amount) ELSE daily_used END
    WHERE id = x.key_id;
  IF x.agent_id IS NOT NULL AND chain IS NOT NULL THEN
    UPDATE agents SET budget = budget + x.amount WHERE id = x.agent_id;
    UPDATE agents SET daily_used = CASE WHEN daily_date = x.reserved_date
      THEN GREATEST(0, daily_used - x.amount) ELSE daily_used END WHERE id = ANY(chain);
  ELSE
    -- Account key, or an agent chain that no longer exists (only possible
    -- by hand-editing the database: closing is refused while a hold is
    -- open). Credits go back to the account, never vanish.
    UPDATE users SET balance = balance + x.amount WHERE id = x.user_id;
  END IF;
  UPDATE users SET daily_used = CASE WHEN daily_date = x.reserved_date
    THEN GREATEST(0, daily_used - x.amount) ELSE daily_used END WHERE id = x.user_id;
  UPDATE reservations SET status = 'refunded', reason = p_reason, updated_at = now() WHERE id = x.id;
  RETURN true;
END $fn$`,

  // Charge the actual cost (never more than the hold), return the excess,
  // and write the receipt and ledger row in the same transaction.
  `CREATE OR REPLACE FUNCTION velta_settle(
  p_id TEXT, p_receipt TEXT, p_key_name TEXT, p_model TEXT, p_tier TEXT,
  p_tokens_in INT, p_tokens_out INT, p_cost BIGINT
) RETURNS BOOLEAN LANGUAGE plpgsql AS $fn$
DECLARE x reservations%ROWTYPE; excess BIGINT; chain TEXT[];
BEGIN
  SELECT * INTO x FROM reservations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR x.status <> 'held' OR p_cost < 0 OR p_cost > x.amount THEN RETURN false; END IF;
  excess := x.amount - p_cost;
  PERFORM 1 FROM api_keys WHERE id = x.key_id FOR UPDATE;
  IF x.agent_id IS NOT NULL THEN chain := velta_lock_agent_chain(x.agent_id, x.user_id); END IF;
  PERFORM 1 FROM users WHERE id = x.user_id FOR UPDATE;
  UPDATE api_keys SET reserved = GREATEST(0, reserved - x.amount), spent = spent + p_cost,
    calls = calls + 1, last_used = now(),
    daily_used = CASE WHEN daily_date = x.reserved_date THEN GREATEST(0, daily_used - excess) ELSE daily_used END
    WHERE id = x.key_id;
  IF x.agent_id IS NOT NULL AND chain IS NOT NULL THEN
    UPDATE agents SET budget = budget + excess, spent = spent + p_cost, receipts = receipts + 1
      WHERE id = x.agent_id;
    UPDATE agents SET daily_used = CASE WHEN daily_date = x.reserved_date
      THEN GREATEST(0, daily_used - excess) ELSE daily_used END WHERE id = ANY(chain);
  ELSE
    UPDATE users SET balance = balance + excess WHERE id = x.user_id;
  END IF;
  UPDATE users SET daily_used = CASE WHEN daily_date = x.reserved_date
    THEN GREATEST(0, daily_used - excess) ELSE daily_used END WHERE id = x.user_id;
  INSERT INTO receipts(id,user_id,agent_id,key_id,model,tier,tokens_in,tokens_out,cost,prompt_hash)
    VALUES(p_receipt,x.user_id,x.agent_id,x.key_id,p_model,p_tier,p_tokens_in,p_tokens_out,p_cost,x.prompt_hash);
  INSERT INTO ledger(user_id,agent_id,kind,description,amount,ref)
    VALUES(x.user_id,x.agent_id,'usage',p_model || ' via ' || p_key_name,-p_cost,'receipt:' || p_receipt);
  UPDATE reservations SET status = 'settled', receipt_id = p_receipt, updated_at = now() WHERE id = x.id;
  RETURN true;
END $fn$`,

  // Fund or withdraw an agent budget. A root agent trades with the account
  // balance; a sub-agent trades only with its parent's budget, so a parent
  // can never be bypassed and the account ledger amount for a sub-agent
  // move is 0 (the description carries the figure).
  `CREATE OR REPLACE FUNCTION velta_move_agent_budget(
  p_user TEXT, p_agent TEXT, p_amount BIGINT, p_direction TEXT, p_description TEXT
) RETURNS TEXT LANGUAGE plpgsql AS $fn$
DECLARE a agents%ROWTYPE; parent agents%ROWTYPE; u users%ROWTYPE; ledger_amount BIGINT;
BEGIN
  IF p_amount <= 0 OR p_direction NOT IN ('fund','withdraw') THEN RETURN 'bad_amount'; END IF;
  SELECT * INTO a FROM agents WHERE id = p_agent AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF a.parent_agent_id IS NOT NULL THEN
    SELECT * INTO parent FROM agents WHERE id = a.parent_agent_id AND user_id = p_user FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF p_direction = 'fund' THEN
      IF parent.budget < p_amount THEN RETURN 'insufficient_funds'; END IF;
      UPDATE agents SET budget = budget - p_amount WHERE id = parent.id;
      UPDATE agents SET budget = budget + p_amount WHERE id = a.id;
    ELSE
      IF a.budget < p_amount THEN RETURN 'insufficient_funds'; END IF;
      UPDATE agents SET budget = budget - p_amount WHERE id = a.id;
      UPDATE agents SET budget = budget + p_amount WHERE id = parent.id;
    END IF;
    ledger_amount := 0;
  ELSE
    SELECT * INTO u FROM users WHERE id = p_user FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF p_direction = 'fund' THEN
      IF u.balance < p_amount THEN RETURN 'insufficient_funds'; END IF;
      UPDATE users SET balance = balance - p_amount WHERE id = u.id;
      UPDATE agents SET budget = budget + p_amount WHERE id = a.id;
      ledger_amount := -p_amount;
    ELSE
      IF a.budget < p_amount THEN RETURN 'insufficient_funds'; END IF;
      UPDATE agents SET budget = budget - p_amount WHERE id = a.id;
      UPDATE users SET balance = balance + p_amount WHERE id = u.id;
      ledger_amount := p_amount;
    END IF;
  END IF;
  INSERT INTO ledger(user_id,agent_id,kind,description,amount)
    VALUES(p_user, a.id, 'fund', p_description, ledger_amount);
  RETURN 'ok';
END $fn$`,

  // Close an agent: refuse while it has sub-agents or a call in flight,
  // revoke (never merely pause) its keys so they cannot be resumed against
  // the account, and return the remaining budget to the parent or account.
  `CREATE OR REPLACE FUNCTION velta_close_agent(p_user TEXT, p_agent TEXT)
RETURNS TEXT LANGUAGE plpgsql AS $fn$
DECLARE a agents%ROWTYPE;
BEGIN
  PERFORM 1 FROM agents WHERE id = p_agent AND user_id = p_user;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  PERFORM 1 FROM api_keys WHERE agent_id = p_agent AND user_id = p_user FOR UPDATE;
  SELECT * INTO a FROM agents WHERE id = p_agent AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF EXISTS (SELECT 1 FROM agents WHERE parent_agent_id = a.id) THEN RETURN 'has_children'; END IF;
  IF EXISTS (SELECT 1 FROM reservations WHERE agent_id = a.id AND status = 'held') THEN
    RETURN 'request_in_progress';
  END IF;
  IF a.parent_agent_id IS NOT NULL THEN
    PERFORM 1 FROM agents WHERE id = a.parent_agent_id AND user_id = p_user FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    UPDATE agents SET budget = budget + a.budget WHERE id = a.parent_agent_id;
  ELSE
    PERFORM 1 FROM users WHERE id = p_user FOR UPDATE;
    UPDATE users SET balance = balance + a.budget WHERE id = p_user;
  END IF;
  UPDATE api_keys SET status = 'revoked', revoked_at = now()
    WHERE agent_id = a.id AND user_id = p_user AND status <> 'revoked';
  DELETE FROM agents WHERE id = a.id;
  INSERT INTO ledger(user_id,kind,description,amount)
    VALUES(p_user, 'fund', 'Closed ' || a.name || ', budget returned',
           CASE WHEN a.parent_agent_id IS NULL THEN a.budget ELSE 0 END);
  RETURN 'ok';
END $fn$`,
];

export const ACCOUNTS_SCHEMA_SQL =
  '-- Velta account schema. Generated from lib/accounts-schema.js — edit that\n' +
  '-- file, then regenerate this one (see ACCOUNTS.md). Idempotent: safe to\n' +
  '-- run on a fresh database or over the first account schema.\n\n' +
  ACCOUNTS_SCHEMA.map((s) => s.trim() + ';\n').join('\n');

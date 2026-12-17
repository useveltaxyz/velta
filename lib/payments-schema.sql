-- Velta payments schema (Postgres / Neon) — DRAFT MIGRATION, NEVER EXECUTED.
--
-- There is no database: item 1 (Neon, Google OAuth, operator email, funded
-- OpenRouter key) has not been chosen. Nothing in the app reads this file.
-- It exists so the money schema can be reviewed before accounts exist, and
-- so the concurrency story is written down: lib/payments.js proves the
-- arithmetic in one process, but across server instances only row locks in
-- one database transaction prevent overspend. Before any real use this must
-- be run against a scratch Postgres, load-tested with concurrent reservers,
-- and reviewed; treat every line as unproven until then.
--
-- Conventions, matching lib/payments.js:
--   * Amounts are BIGINT micro-USD. No floats, ever.
--   * Double entry: entries of one journal transaction sum to exactly zero.
--   * Every account except external:* stays >= 0 (checked in the posting
--     function while the account rows are locked, plus a CHECK below).
--   * Idempotency is a UNIQUE(scope, idempotency_key) row with a parameter
--     fingerprint, inserted in the same transaction as the journal rows.
--   * The existing free-tier tables in lib/core.js (users.balance, the
--     single-entry ledger, reservations) are test credits. A real activation
--     must decide explicitly whether test credits convert, expire, or stay a
--     separate non-money balance; this schema does not silently absorb them.

BEGIN;

CREATE TABLE IF NOT EXISTS pay_accounts (
  account     TEXT PRIMARY KEY,            -- user:<id>:available, operator:revenue, ...
  balance     BIGINT NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pay_accounts_non_negative
    CHECK (balance >= 0 OR account LIKE 'external:%')
);

CREATE TABLE IF NOT EXISTS pay_journal (
  id          BIGSERIAL PRIMARY KEY,
  kind        TEXT NOT NULL,               -- deposit_credit, reserve, settle, velta_pay, ...
  ref         TEXT NOT NULL,               -- reservation / sale / payout / chain event id
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pay_journal_ref ON pay_journal (ref);

CREATE TABLE IF NOT EXISTS pay_entries (
  journal_id  BIGINT NOT NULL REFERENCES pay_journal(id),
  account     TEXT NOT NULL REFERENCES pay_accounts(account),
  amount      BIGINT NOT NULL CHECK (amount <> 0),
  PRIMARY KEY (journal_id, account)
);
CREATE INDEX IF NOT EXISTS pay_entries_account ON pay_entries (account, journal_id);

-- One row per accepted idempotent operation, written in the same transaction
-- as its journal rows. Replay = same fingerprint, return stored result.
-- Same key, different fingerprint = 409 in the application layer.
CREATE TABLE IF NOT EXISTS pay_idempotency (
  scope           TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  fingerprint     TEXT NOT NULL,
  journal_id      BIGINT REFERENCES pay_journal(id),
  result          JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, idempotency_key)
);

CREATE TABLE IF NOT EXISTS pay_reservations (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  amount      BIGINT NOT NULL CHECK (amount > 0),
  actual      BIGINT CHECK (actual >= 0 AND actual <= amount),
  purpose     TEXT NOT NULL DEFAULT 'completion',
  status      TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','settled','refunded')),
  reason      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pay_reservations_held ON pay_reservations (status, created_at);

CREATE TABLE IF NOT EXISTS pay_sales (
  id            TEXT PRIMARY KEY,
  buyer_id      TEXT NOT NULL,
  seller_id     TEXT NOT NULL CHECK (seller_id <> buyer_id),
  listing_id    TEXT NOT NULL,
  price         BIGINT NOT NULL CHECK (price > 0),
  fee           BIGINT NOT NULL CHECK (fee >= 0 AND fee <= price),
  status        TEXT NOT NULL CHECK (status IN ('pending','payable','refunded')),
  matures_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Payouts are an operator queue, never an automatic send. destination_ref is
-- an opaque reference to a destination verified outside this schema;
-- external_ref (e.g. tx hash) is required before a payout may be 'sent'.
CREATE TABLE IF NOT EXISTS pay_payouts (
  id              TEXT PRIMARY KEY,
  seller_id       TEXT NOT NULL,
  amount          BIGINT NOT NULL CHECK (amount > 0),
  destination_ref TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','cancelled','sent')),
  external_ref    TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pay_payouts_sent_needs_ref
    CHECK (status <> 'sent' OR external_ref IS NOT NULL)
);

-- One row per on-chain deposit event ever credited. The primary key is the
-- dedupe: a watcher restart or a replayed log batch cannot credit twice.
-- block_hash is kept so a later reorg check can compare and freeze.
CREATE TABLE IF NOT EXISTS pay_deposit_events (
  chain_id      INT NOT NULL,
  tx_hash       TEXT NOT NULL,
  log_index     INT NOT NULL,
  user_id       TEXT NOT NULL,
  from_address  TEXT NOT NULL,
  amount        BIGINT NOT NULL CHECK (amount > 0),
  block_number  BIGINT NOT NULL,
  block_hash    TEXT NOT NULL,
  journal_id    BIGINT REFERENCES pay_journal(id),
  credited_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, tx_hash, log_index)
);

-- x402 replay guard (only relevant if a facilitator ever exists for 4663).
CREATE TABLE IF NOT EXISTS pay_x402_nonces (
  payer       TEXT NOT NULL,
  nonce       TEXT NOT NULL,
  used_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (payer, nonce)
);

-- The only way money moves. Locks every touched account row in a FIXED order
-- (sorted by account name, so two concurrent transfers in opposite
-- directions cannot deadlock), checks the entries sum to zero and no
-- non-external account goes negative, then writes journal + entries +
-- balances atomically. Callers run this inside their own transaction together
-- with the idempotency / reservation / sale row changes.
--
-- p_entries: JSONB array of {"account": text, "amount": bigint}
CREATE OR REPLACE FUNCTION velta_pay_post(p_kind TEXT, p_ref TEXT, p_entries JSONB)
RETURNS BIGINT
LANGUAGE plpgsql AS $$
DECLARE
  e RECORD;
  v_total BIGINT := 0;
  v_count INT := 0;
  v_journal BIGINT;
  v_balance BIGINT;
BEGIN
  -- Create missing accounts first, then lock in sorted order.
  INSERT INTO pay_accounts (account)
  SELECT x.account FROM jsonb_to_recordset(p_entries) AS x(account TEXT, amount BIGINT)
  ON CONFLICT (account) DO NOTHING;

  PERFORM 1 FROM pay_accounts
  WHERE account IN (SELECT x.account FROM jsonb_to_recordset(p_entries) AS x(account TEXT, amount BIGINT))
  ORDER BY account
  FOR UPDATE;

  FOR e IN SELECT * FROM jsonb_to_recordset(p_entries) AS x(account TEXT, amount BIGINT)
           ORDER BY x.account
  LOOP
    IF e.amount = 0 THEN CONTINUE; END IF;
    v_total := v_total + e.amount;
    v_count := v_count + 1;
    SELECT balance INTO v_balance FROM pay_accounts WHERE account = e.account;
    IF v_balance + e.amount < 0 AND e.account NOT LIKE 'external:%' THEN
      RAISE EXCEPTION 'insufficient_balance: %', e.account USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  IF v_count < 2 THEN RAISE EXCEPTION 'invalid_journal: fewer than two non-zero entries'; END IF;
  IF v_total <> 0 THEN RAISE EXCEPTION 'unbalanced_journal: sums to %', v_total; END IF;

  INSERT INTO pay_journal (kind, ref) VALUES (p_kind, p_ref) RETURNING id INTO v_journal;

  FOR e IN SELECT * FROM jsonb_to_recordset(p_entries) AS x(account TEXT, amount BIGINT)
           ORDER BY x.account
  LOOP
    IF e.amount = 0 THEN CONTINUE; END IF;
    INSERT INTO pay_entries (journal_id, account, amount) VALUES (v_journal, e.account, e.amount);
    UPDATE pay_accounts SET balance = balance + e.amount, updated_at = now()
    WHERE account = e.account;
  END LOOP;

  RETURN v_journal;
END;
$$;

-- Audit view: every row here is a bug or tampering. A real deployment alerts
-- on a non-empty result and freezes payments.
CREATE OR REPLACE VIEW pay_ledger_audit AS
SELECT a.account, a.balance, COALESCE(SUM(e.amount), 0) AS journal_balance
FROM pay_accounts a LEFT JOIN pay_entries e ON e.account = a.account
GROUP BY a.account, a.balance
HAVING a.balance <> COALESCE(SUM(e.amount), 0);

COMMIT;

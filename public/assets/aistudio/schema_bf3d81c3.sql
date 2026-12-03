-- =====================================================================
-- Dukaan Dost: PostgreSQL schema (voice billing + stock + udhaar ledger)
--
-- Design rules
--  1. Gemini never writes here. It only proposes a draft; the backend
--     validates it and commits inside ONE database transaction.
--  2. ledger_entries, stock_movements and action_log are append-only.
--     Undo = a reversal row, never an UPDATE or DELETE.
--  3. The database itself blocks oversell, double commit, overpayment
--     and credit to an unnamed customer, so a backend bug cannot corrupt
--     the books.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- fuzzy name / alias matching

-- ---------- helpers ---------------------------------------------------
CREATE OR REPLACE FUNCTION forbid_update_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed (append-only). Use a reversal entry.',
    TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------- customers -------------------------------------------------
CREATE TABLE customers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (length(trim(name)) >= 2),
  name_alt     text,            -- same name in the other script (Telugu <-> Roman)
  area_tag     text,            -- e.g. 'Main Road', used to tell duplicate names apart
  phone        text CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{10,12}$'),
  credit_limit numeric(12,2) CHECK (credit_limit IS NULL OR credit_limit >= 0),
                                -- above this, the shopkeeper must explicitly approve
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customers_name_trgm     ON customers USING gin (lower(name) gin_trgm_ops);
CREATE INDEX customers_name_alt_trgm ON customers USING gin (lower(name_alt) gin_trgm_ops);

-- ---------- items + multilingual aliases ------------------------------
CREATE TABLE items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL UNIQUE,
  unit         text NOT NULL CHECK (unit IN ('kg','g','litre','ml','pcs','packet')),
  price        numeric(10,2) CHECK (price IS NULL OR price >= 0),  -- NULL = price not set, billing blocked
  stock_qty    numeric(12,3) NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),  -- maintained by trigger only
  low_stock_at numeric(12,3) NOT NULL DEFAULT 0 CHECK (low_stock_at >= 0),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE item_aliases (
  id      bigserial PRIMARY KEY,
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  alias   text NOT NULL CHECK (length(trim(alias)) >= 1),
  lang    text NOT NULL CHECK (lang IN ('te','te-en','en','hi','or','other'))
);
CREATE UNIQUE INDEX item_aliases_unique ON item_aliases (item_id, lower(alias));
CREATE INDEX item_aliases_trgm ON item_aliases USING gin (lower(alias) gin_trgm_ops);
-- Adding a new language later = inserting alias rows. No code change.

-- ---------- drafts (what Gemini proposes; nothing here moves money) ---
CREATE TABLE drafts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key  text NOT NULL UNIQUE,   -- same key twice = same draft, never two bills
  status           text NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft','awaiting_confirmation','committed','cancelled','rejected')),
  payload          jsonb NOT NULL,         -- proposed customer, items, payment split
  transcript       text,
  language         text,
  confidence       numeric(3,2) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  needs_approval   boolean NOT NULL DEFAULT false,
  approval_reason  text,                   -- e.g. 'credit limit exceeded', 'new customer'
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  committed_at     timestamptz
);
CREATE TRIGGER drafts_touch BEFORE UPDATE ON drafts
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------- bills -----------------------------------------------------
CREATE TABLE bills (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_no       bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  draft_id      uuid NOT NULL UNIQUE REFERENCES drafts(id),  -- one bill per draft = no double commit
  customer_id   uuid REFERENCES customers(id),               -- NULL = walk-in customer
  total         numeric(12,2) NOT NULL CHECK (total >= 0),
  paid_amount   numeric(12,2) NOT NULL DEFAULT 0,
  payment_mode  text NOT NULL CHECK (payment_mode IN ('cash','upi','mixed','udhaar')),
  udhaar_amount numeric(12,2) GENERATED ALWAYS AS (total - paid_amount) STORED,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','reversed')),
  reversed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (paid_amount >= 0 AND paid_amount <= total),
  CHECK (total - paid_amount = 0 OR customer_id IS NOT NULL)  -- credit needs a named customer
);
CREATE INDEX bills_customer_idx ON bills (customer_id, created_at DESC);

CREATE TABLE bill_items (
  id         bigserial PRIMARY KEY,
  bill_id    uuid NOT NULL REFERENCES bills(id),
  item_id    uuid NOT NULL REFERENCES items(id),
  qty        numeric(12,3) NOT NULL CHECK (qty > 0),
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),  -- price frozen at billing time
  line_total numeric(12,2) GENERATED ALWAYS AS (round(qty * unit_price, 2)) STORED
);
CREATE INDEX bill_items_bill_idx ON bill_items (bill_id);

-- ---------- ledger (append-only, signed deltas) ------------------------
-- delta > 0: customer owes more (udhaar). delta < 0: customer owes less.
-- balance = SUM(delta). Never store a balance column that can drift.
CREATE TABLE ledger_entries (
  id                bigserial PRIMARY KEY,
  customer_id       uuid NOT NULL REFERENCES customers(id),
  entry_type        text NOT NULL CHECK (entry_type IN ('credit','repayment','reversal')),
  delta             numeric(12,2) NOT NULL CHECK (delta <> 0),
  bill_id           uuid REFERENCES bills(id),
  draft_id          uuid REFERENCES drafts(id),
  reverses_entry_id bigint UNIQUE REFERENCES ledger_entries(id),  -- an entry can be reversed once
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((entry_type = 'credit'    AND delta > 0)
      OR (entry_type = 'repayment' AND delta < 0)
      OR  entry_type = 'reversal'),
  CHECK ((entry_type = 'reversal') = (reverses_entry_id IS NOT NULL))
);
CREATE INDEX ledger_customer_idx ON ledger_entries (customer_id, created_at DESC);
-- a draft can create at most one non-reversal ledger entry
CREATE UNIQUE INDEX ledger_one_entry_per_draft
  ON ledger_entries (draft_id) WHERE draft_id IS NOT NULL AND entry_type <> 'reversal';

CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

-- Block overpayment. Locks the customer row so two simultaneous
-- repayments cannot both pass the check.
CREATE OR REPLACE FUNCTION ledger_no_overpay() RETURNS trigger AS $$
DECLARE current_balance numeric(12,2);
BEGIN
  IF NEW.entry_type = 'repayment' THEN
    PERFORM 1 FROM customers WHERE id = NEW.customer_id FOR UPDATE;
    SELECT COALESCE(SUM(delta), 0) INTO current_balance
      FROM ledger_entries WHERE customer_id = NEW.customer_id;
    IF current_balance + NEW.delta < 0 THEN
      RAISE EXCEPTION 'REPAYMENT_EXCEEDS_DUE: due is %, repayment is %',
        current_balance, -NEW.delta USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_no_overpay_trg BEFORE INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_no_overpay();

-- ---------- stock (append-only movements drive items.stock_qty) --------
CREATE TABLE stock_movements (
  id         bigserial PRIMARY KEY,
  item_id    uuid NOT NULL REFERENCES items(id),
  delta      numeric(12,3) NOT NULL CHECK (delta <> 0),   -- negative = sold
  reason     text NOT NULL CHECK (reason IN ('sale','restock','adjustment','reversal')),
  bill_id    uuid REFERENCES bills(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_item_idx ON stock_movements (item_id, created_at DESC);

CREATE TRIGGER stock_append_only BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

-- Applying the movement updates items.stock_qty. If it would go below
-- zero, items' CHECK (stock_qty >= 0) fails and the WHOLE bill rolls back.
-- The UPDATE also row-locks the item, so concurrent sales serialize safely.
CREATE OR REPLACE FUNCTION apply_stock_movement() RETURNS trigger AS $$
BEGIN
  UPDATE items SET stock_qty = stock_qty + NEW.delta WHERE id = NEW.item_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_apply AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();

-- ---------- action log (what the agent and the human did) --------------
CREATE TABLE action_log (
  id         bigserial PRIMARY KEY,
  draft_id   uuid REFERENCES drafts(id),
  actor      text NOT NULL CHECK (actor IN ('shopkeeper','agent','backend')),
  action     text NOT NULL,         -- 'proposed_draft', 'read_back', 'confirmed', 'committed', 'rejected', 'reversed' ...
  detail     jsonb NOT NULL DEFAULT '{}',
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX action_log_draft_idx ON action_log (draft_id, created_at);

CREATE TRIGGER action_log_append_only BEFORE UPDATE OR DELETE ON action_log
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

-- ---------- views -----------------------------------------------------
CREATE VIEW customer_balances AS
SELECT c.id AS customer_id, c.name, c.area_tag,
       COALESCE(SUM(l.delta), 0)::numeric(12,2) AS balance
FROM customers c
LEFT JOIN ledger_entries l ON l.customer_id = c.id
GROUP BY c.id;

CREATE VIEW low_stock AS
SELECT id, name, unit, stock_qty, low_stock_at
FROM items
WHERE active AND stock_qty <= low_stock_at;

CREATE VIEW daily_sales AS
SELECT (created_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
       count(*)           AS bills,
       sum(total)         AS sales,
       sum(paid_amount)   AS collected,
       sum(udhaar_amount) AS credit_given
FROM bills
WHERE status = 'active'
GROUP BY 1;

-- ---------- fuzzy lookups used by the backend ---------------------------
-- Customer (shows ALL close matches so duplicates are never picked silently):
--   SELECT id, name, area_tag, similarity(lower(name), lower($1)) AS score
--   FROM customers
--   WHERE lower(name) % lower($1) OR lower(name_alt) % lower($1)
--   ORDER BY score DESC LIMIT 5;
-- Item by spoken word:
--   SELECT DISTINCT i.id, i.name, similarity(lower(a.alias), lower($1)) AS score
--   FROM item_aliases a JOIN items i ON i.id = a.item_id
--   WHERE lower(a.alias) % lower($1) ORDER BY score DESC LIMIT 5;
-- NOTE: test pg_trgm on Telugu script with your database locale; if matching
-- is weak, match on the Roman spelling (name_alt / romanized alias) instead.

-- =====================================================================
-- DEMO SEED (illustrative data only, not real customers or prices)
-- =====================================================================
INSERT INTO customers (name, area_tag) VALUES
  ('Ramesh',  'Main Road'),
  ('Ramesh',  'Lane 2'),        -- duplicate name on purpose, for the disambiguation demo
  ('Lakshmi', 'Temple Street'),
  ('Suresh',  'Lane 2');

INSERT INTO items (name, unit, price, low_stock_at) VALUES
  ('Rice',        'kg',    55, 10),
  ('Cooking oil', 'litre', 140, 5),
  ('Toor dal',    'kg',    120, 5),
  ('Milk',        'litre', 56, 5);

INSERT INTO item_aliases (item_id, alias, lang)
SELECT i.id, a.alias, a.lang
FROM items i
JOIN (VALUES
  ('Rice',        'rice',    'en'), ('Rice',        'biyyam', 'te-en'), ('Rice',        'బియ్యం',  'te'), ('Rice',        'chawal', 'hi'),
  ('Cooking oil', 'oil',     'en'), ('Cooking oil', 'nune',   'te-en'), ('Cooking oil', 'నూనె',    'te'), ('Cooking oil', 'tel',    'hi'),
  ('Toor dal',    'dal',     'en'), ('Toor dal',    'pappu',  'te-en'), ('Toor dal',    'పప్పు',   'te'), ('Toor dal',    'dal',    'hi'),
  ('Milk',        'milk',    'en'), ('Milk',        'paalu',  'te-en'), ('Milk',        'పాలు',    'te'), ('Milk',        'doodh',  'hi')
) AS a(item_name, alias, lang) ON a.item_name = i.name
ON CONFLICT DO NOTHING;

-- Opening stock goes through stock_movements so the history stays complete.
INSERT INTO stock_movements (item_id, delta, reason)
SELECT i.id, v.qty::numeric, 'restock'
FROM items i
JOIN (VALUES ('Rice', 100), ('Cooking oil', 40), ('Toor dal', 30), ('Milk', 20)) AS v(item_name, qty)
  ON v.item_name = i.name;

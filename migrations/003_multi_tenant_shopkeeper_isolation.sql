-- =====================================================================
-- 003: Multi-tenant shopkeeper ownership & data isolation (non-destructive)
--
-- Preserves all existing rows (legacy rows remain owner_id IS NULL and are
-- never deleted, overwritten, or exposed to authenticated tenants).
-- Enforces per-owner unique constraints, composite tenant indexes, and
-- cross-tenant foreign-reference integrity triggers at the DB layer.
-- =====================================================================

CREATE TABLE IF NOT EXISTS shopkeepers (
  id           text PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 128),
  email        text,
  display_name text,
  seeded_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'shopkeepers_touch'
  ) THEN
    CREATE TRIGGER shopkeepers_touch BEFORE UPDATE ON shopkeepers
      FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
  END IF;
END $$;

-- Add nullable owner_id columns cleanly without modifying or deleting existing rows.
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS owner_id text REFERENCES shopkeepers(id);

ALTER TABLE items
  ADD COLUMN IF NOT EXISTS owner_id text REFERENCES shopkeepers(id);

ALTER TABLE drafts
  ADD COLUMN IF NOT EXISTS owner_id text REFERENCES shopkeepers(id);

ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS owner_id text REFERENCES shopkeepers(id);

ALTER TABLE ledger_entries
  ADD COLUMN IF NOT EXISTS owner_id text REFERENCES shopkeepers(id);

ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS owner_id text REFERENCES shopkeepers(id);

ALTER TABLE action_log
  ADD COLUMN IF NOT EXISTS owner_id text REFERENCES shopkeepers(id);

-- Replace global item name uniqueness and global draft idempotency uniqueness
-- with per-shopkeeper uniqueness (preserving legacy NULL-owner uniqueness too).
ALTER TABLE items DROP CONSTRAINT IF EXISTS items_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS items_owner_lower_name_uidx
  ON items (owner_id, lower(name)) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS items_legacy_lower_name_uidx
  ON items (lower(name)) WHERE owner_id IS NULL;

ALTER TABLE drafts DROP CONSTRAINT IF EXISTS drafts_idempotency_key_key;
CREATE UNIQUE INDEX IF NOT EXISTS drafts_owner_idempotency_uidx
  ON drafts (owner_id, idempotency_key) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS drafts_legacy_idempotency_uidx
  ON drafts (idempotency_key) WHERE owner_id IS NULL;

-- Composite tenant indexes for isolated lookups & pagination.
CREATE INDEX IF NOT EXISTS customers_owner_name_idx
  ON customers (owner_id, name, area_tag);
CREATE INDEX IF NOT EXISTS items_owner_active_idx
  ON items (owner_id, active, name);
CREATE INDEX IF NOT EXISTS drafts_owner_created_idx
  ON drafts (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bills_owner_created_idx
  ON bills (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ledger_entries_owner_created_idx
  ON ledger_entries (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ledger_entries_owner_customer_idx
  ON ledger_entries (owner_id, customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS stock_movements_owner_item_idx
  ON stock_movements (owner_id, item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS action_log_owner_created_idx
  ON action_log (owner_id, created_at DESC);

-- Prevent overpayment check from ever mixing rows across tenants.
CREATE OR REPLACE FUNCTION ledger_no_overpay() RETURNS trigger AS $$
DECLARE current_balance numeric(12,2);
BEGIN
  IF NEW.entry_type = 'repayment' THEN
    PERFORM 1 FROM customers WHERE id = NEW.customer_id FOR UPDATE;
    SELECT COALESCE(SUM(delta), 0) INTO current_balance
      FROM ledger_entries
     WHERE customer_id = NEW.customer_id
       AND owner_id IS NOT DISTINCT FROM NEW.owner_id;
    IF current_balance + NEW.delta < 0 THEN
      RAISE EXCEPTION 'REPAYMENT_EXCEEDS_DUE: due is %, repayment is %',
        current_balance, -NEW.delta USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Database-level cross-tenant reference guard.
CREATE OR REPLACE FUNCTION enforce_tenant_reference_match() RETURNS trigger AS $$
DECLARE ref_owner text;
BEGIN
  IF TG_TABLE_NAME = 'bills' THEN
    SELECT owner_id INTO ref_owner FROM drafts WHERE id = NEW.draft_id;
    IF ref_owner IS DISTINCT FROM NEW.owner_id THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: draft owner mismatch on bills' USING ERRCODE = '23514';
    END IF;
    IF NEW.customer_id IS NOT NULL THEN
      SELECT owner_id INTO ref_owner FROM customers WHERE id = NEW.customer_id;
      IF ref_owner IS DISTINCT FROM NEW.owner_id THEN
        RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: customer owner mismatch on bills' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'bill_items' THEN
    SELECT owner_id INTO ref_owner FROM bills WHERE id = NEW.bill_id;
    IF EXISTS (SELECT 1 FROM items i WHERE i.id = NEW.item_id AND i.owner_id IS DISTINCT FROM ref_owner) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: item owner mismatch on bill_items' USING ERRCODE = '23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'ledger_entries' THEN
    SELECT owner_id INTO ref_owner FROM customers WHERE id = NEW.customer_id;
    IF ref_owner IS DISTINCT FROM NEW.owner_id THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: customer owner mismatch on ledger_entries' USING ERRCODE = '23514';
    END IF;
    IF NEW.bill_id IS NOT NULL THEN
      SELECT owner_id INTO ref_owner FROM bills WHERE id = NEW.bill_id;
      IF ref_owner IS DISTINCT FROM NEW.owner_id THEN
        RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: bill owner mismatch on ledger_entries' USING ERRCODE = '23514';
      END IF;
    END IF;
    IF NEW.draft_id IS NOT NULL THEN
      SELECT owner_id INTO ref_owner FROM drafts WHERE id = NEW.draft_id;
      IF ref_owner IS DISTINCT FROM NEW.owner_id THEN
        RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: draft owner mismatch on ledger_entries' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'stock_movements' THEN
    SELECT owner_id INTO ref_owner FROM items WHERE id = NEW.item_id;
    IF ref_owner IS DISTINCT FROM NEW.owner_id THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: item owner mismatch on stock_movements' USING ERRCODE = '23514';
    END IF;
    IF NEW.bill_id IS NOT NULL THEN
      SELECT owner_id INTO ref_owner FROM bills WHERE id = NEW.bill_id;
      IF ref_owner IS DISTINCT FROM NEW.owner_id THEN
        RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: bill owner mismatch on stock_movements' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'action_log' THEN
    IF NEW.draft_id IS NOT NULL THEN
      SELECT owner_id INTO ref_owner FROM drafts WHERE id = NEW.draft_id;
      IF ref_owner IS DISTINCT FROM NEW.owner_id THEN
        RAISE EXCEPTION 'CROSS_TENANT_REFERENCE: draft owner mismatch on action_log' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'bills_tenant_guard') THEN
    CREATE TRIGGER bills_tenant_guard BEFORE INSERT OR UPDATE ON bills
      FOR EACH ROW EXECUTE FUNCTION enforce_tenant_reference_match();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'bill_items_tenant_guard') THEN
    CREATE TRIGGER bill_items_tenant_guard BEFORE INSERT ON bill_items
      FOR EACH ROW EXECUTE FUNCTION enforce_tenant_reference_match();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ledger_entries_tenant_guard') THEN
    CREATE TRIGGER ledger_entries_tenant_guard BEFORE INSERT ON ledger_entries
      FOR EACH ROW EXECUTE FUNCTION enforce_tenant_reference_match();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'stock_movements_tenant_guard') THEN
    CREATE TRIGGER stock_movements_tenant_guard BEFORE INSERT ON stock_movements
      FOR EACH ROW EXECUTE FUNCTION enforce_tenant_reference_match();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'action_log_tenant_guard') THEN
    CREATE TRIGGER action_log_tenant_guard BEFORE INSERT ON action_log
      FOR EACH ROW EXECUTE FUNCTION enforce_tenant_reference_match();
  END IF;
END $$;

-- Preserve existing view columns while exposing owner_id for tenant-scoped queries.
CREATE OR REPLACE VIEW customer_balances AS
SELECT c.id AS customer_id, c.name, c.area_tag,
       COALESCE(SUM(l.delta), 0)::numeric(12,2) AS balance,
       c.owner_id
FROM customers c
LEFT JOIN ledger_entries l
  ON l.customer_id = c.id
 AND l.owner_id IS NOT DISTINCT FROM c.owner_id
GROUP BY c.id;

CREATE OR REPLACE VIEW low_stock AS
SELECT id, name, unit, stock_qty, low_stock_at, owner_id
FROM items
WHERE active AND stock_qty <= low_stock_at;

CREATE OR REPLACE VIEW daily_sales AS
SELECT (created_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
       count(*)           AS bills,
       sum(total)         AS sales,
       sum(paid_amount)   AS collected,
       sum(udhaar_amount) AS credit_given,
       owner_id
FROM bills
WHERE status = 'active'
GROUP BY 1, owner_id;

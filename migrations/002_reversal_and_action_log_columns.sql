-- Additive migration for stock reversal references and structured action_log metadata.
ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS reverses_movement_id bigint UNIQUE REFERENCES stock_movements(id);

ALTER TABLE action_log
  ADD COLUMN IF NOT EXISTS entity_type text,
  ADD COLUMN IF NOT EXISTS entity_id text,
  ADD COLUMN IF NOT EXISTS outcome text CHECK (outcome IS NULL OR outcome IN ('success', 'rejected', 'error')),
  ADD COLUMN IF NOT EXISTS error_code text;

CREATE INDEX IF NOT EXISTS action_log_outcome_idx ON action_log (created_at DESC, outcome);

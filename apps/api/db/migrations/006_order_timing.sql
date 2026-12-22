ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS prep_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS travel_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS eta_minutes INTEGER;

ALTER TABLE orders
  ADD CONSTRAINT chk_orders_prep_minutes_nonnegative
    CHECK (prep_minutes IS NULL OR prep_minutes >= 0),
  ADD CONSTRAINT chk_orders_travel_minutes_nonnegative
    CHECK (travel_minutes IS NULL OR travel_minutes >= 0),
  ADD CONSTRAINT chk_orders_eta_minutes_nonnegative
    CHECK (eta_minutes IS NULL OR eta_minutes >= 0),
  ADD CONSTRAINT chk_orders_eta_minutes_consistent
    CHECK (
      prep_minutes IS NULL
      OR travel_minutes IS NULL
      OR eta_minutes IS NULL
      OR eta_minutes = prep_minutes + travel_minutes
    );

CREATE INDEX IF NOT EXISTS idx_orders_user_created_at
  ON orders (user_id, created_at DESC);

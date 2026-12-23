CREATE TABLE IF NOT EXISTS order_approvals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preview_id    UUID NOT NULL REFERENCES checkout_previews(id) ON DELETE CASCADE,
  cart_id       UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  cart_version  INTEGER NOT NULL CHECK (cart_version >= 1),
  total_paise   INTEGER NOT NULL CHECK (total_paise >= 0),
  expires_at    TIMESTAMPTZ NOT NULL,
  used_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_order_approvals_preview_unused
  ON order_approvals (preview_id)
  WHERE used_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_order_approvals_user_id
  ON order_approvals (user_id);

CREATE INDEX IF NOT EXISTS idx_order_approvals_expires_at
  ON order_approvals (expires_at)
  WHERE used_at IS NULL;

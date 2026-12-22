CREATE TABLE IF NOT EXISTS checkout_previews (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_id             UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  cart_version        INTEGER NOT NULL CHECK (cart_version >= 1),
  restaurant_id       TEXT NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  subtotal_paise      INTEGER NOT NULL CHECK (subtotal_paise >= 0),
  delivery_fee_paise  INTEGER NOT NULL CHECK (delivery_fee_paise >= 0),
  tax_paise           INTEGER NOT NULL CHECK (tax_paise >= 0),
  other_charges_paise INTEGER NOT NULL CHECK (other_charges_paise >= 0),
  total_paise         INTEGER NOT NULL CHECK (total_paise >= 0),
  expires_at          TIMESTAMPTZ NOT NULL,
  used_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > created_at),
  CHECK (total_paise = subtotal_paise + delivery_fee_paise + tax_paise + other_charges_paise)
);

CREATE INDEX IF NOT EXISTS idx_checkout_previews_user_id ON checkout_previews (user_id);
CREATE INDEX IF NOT EXISTS idx_checkout_previews_cart_id ON checkout_previews (cart_id);
CREATE INDEX IF NOT EXISTS idx_checkout_previews_expires_at ON checkout_previews (expires_at);
CREATE INDEX IF NOT EXISTS idx_checkout_previews_unused_expires_at
  ON checkout_previews (expires_at)
  WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS orders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preview_id          UUID NOT NULL UNIQUE REFERENCES checkout_previews(id) ON DELETE CASCADE,
  restaurant_id       TEXT NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  status              TEXT NOT NULL DEFAULT 'placed'
                        CHECK (status IN ('placed', 'cancelled', 'delivered')),
  subtotal_paise      INTEGER NOT NULL CHECK (subtotal_paise >= 0),
  delivery_fee_paise  INTEGER NOT NULL CHECK (delivery_fee_paise >= 0),
  tax_paise           INTEGER NOT NULL CHECK (tax_paise >= 0),
  other_charges_paise INTEGER NOT NULL CHECK (other_charges_paise >= 0),
  total_paise         INTEGER NOT NULL CHECK (total_paise >= 0),
  cancelled_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (total_paise = subtotal_paise + delivery_fee_paise + tax_paise + other_charges_paise),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders (user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id          TEXT NOT NULL REFERENCES dishes(id) ON DELETE RESTRICT,
  dish_name        TEXT NOT NULL CHECK (length(btrim(dish_name)) > 0),
  quantity         INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise > 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_order_items_order_dish UNIQUE (order_id, dish_id)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_dish_id ON order_items (dish_id);

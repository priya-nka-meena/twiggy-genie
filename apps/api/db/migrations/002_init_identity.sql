CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL CHECK (length(btrim(email)) > 0),
  password_hash TEXT NOT NULL CHECK (length(password_hash) > 0),
  full_name     TEXT NOT NULL CHECK (length(btrim(full_name)) > 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id         UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  diet            TEXT NOT NULL DEFAULT 'nonveg'
                    CHECK (diet IN ('veg', 'eggetarian', 'jain', 'nonveg')),
  allergens       TEXT[] NOT NULL DEFAULT '{}',
  default_city    TEXT CHECK (default_city IS NULL OR length(btrim(default_city)) > 0),
  max_spice_level SMALLINT NOT NULL DEFAULT 5 CHECK (max_spice_level BETWEEN 0 AND 5),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_user_profiles_allergens_1d CHECK (
    array_ndims(allergens) IS NULL OR array_ndims(allergens) = 1
  ),
  CONSTRAINT chk_user_profiles_allergens_no_nulls CHECK (
    array_position(allergens, NULL) IS NULL
  ),
  CONSTRAINT chk_user_profiles_allergens_allowed CHECK (
    allergens <@ ARRAY['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']::text[]
  )
);

CREATE TABLE IF NOT EXISTS user_addresses (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label        TEXT NOT NULL CHECK (length(btrim(label)) > 0),
  address_line TEXT NOT NULL CHECK (length(btrim(address_line)) > 0),
  city         TEXT NOT NULL CHECK (length(btrim(city)) > 0),
  lat          DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  is_default   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_addresses_user_id ON user_addresses (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_addresses_one_default
  ON user_addresses (user_id)
  WHERE is_default = TRUE;

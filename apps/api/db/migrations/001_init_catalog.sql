CREATE TABLE IF NOT EXISTS schema_migrations (
  version     TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE restaurants (
  id          TEXT PRIMARY KEY CHECK (id ~ '^R[0-9]{3,}$'),
  name        TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  city        TEXT NOT NULL CHECK (length(btrim(city)) > 0),
  cuisine     TEXT NOT NULL CHECK (length(btrim(cuisine)) > 0),
  description TEXT NOT NULL,
  lat         DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng         DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  rating      NUMERIC(2,1) NOT NULL CHECK (rating >= 0 AND rating <= 5),
  open_hours  TEXT NOT NULL CHECK (
    open_hours ~ '^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$'
  ),
  is_open     BOOLEAN NOT NULL,
  price_band  SMALLINT NOT NULL CHECK (price_band BETWEEN 1 AND 3)
);

CREATE TABLE dishes (
  id            TEXT PRIMARY KEY CHECK (id ~ '^D[0-9]{4,}$'),
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  name          TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  veg_type      TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly BOOLEAN NOT NULL,
  spice_level   SMALLINT NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens     TEXT[],
  price_paise   INTEGER NOT NULL CHECK (price_paise > 0),
  prep_minutes  SMALLINT NOT NULL CHECK (prep_minutes > 0),
  rating        NUMERIC(2,1) NOT NULL CHECK (rating >= 0 AND rating <= 5),
  CONSTRAINT chk_dishes_jain_requires_veg CHECK (NOT jain_friendly OR veg_type = 'veg'),
  CONSTRAINT chk_dishes_allergens_1d CHECK (
    allergens IS NULL OR array_ndims(allergens) IS NULL OR array_ndims(allergens) = 1
  ),
  CONSTRAINT chk_dishes_allergens_no_nulls CHECK (
    allergens IS NULL OR array_position(allergens, NULL) IS NULL
  ),
  CONSTRAINT chk_dishes_allergens_allowed CHECK (
    allergens IS NULL OR allergens <@ ARRAY['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']::text[]
  )
);

CREATE INDEX idx_restaurants_city_open ON restaurants (city, is_open);
CREATE INDEX idx_restaurants_city_cuisine ON restaurants (city, cuisine);
CREATE INDEX idx_restaurants_rating ON restaurants (rating DESC);

CREATE INDEX idx_dishes_restaurant_id ON dishes (restaurant_id);
CREATE INDEX idx_dishes_diet ON dishes (veg_type, jain_friendly);
CREATE INDEX idx_dishes_allergens_gin ON dishes USING GIN (allergens);

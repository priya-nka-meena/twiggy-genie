ALTER TABLE user_profiles
  ALTER COLUMN diet DROP NOT NULL,
  ALTER COLUMN diet DROP DEFAULT,
  ALTER COLUMN allergens DROP NOT NULL,
  ALTER COLUMN allergens DROP DEFAULT,
  ALTER COLUMN max_spice_level DROP NOT NULL,
  ALTER COLUMN max_spice_level DROP DEFAULT;

-- Legacy rows that still carry the original all-default preference values are
-- treated as unset. Rows with any explicit non-default diet, allergen, budget,
-- or spice preference keep their stored values.
UPDATE user_profiles
SET diet = NULL,
    allergens = NULL,
    max_spice_level = NULL
WHERE diet = 'nonveg'
  AND max_spice_level = 5
  AND default_budget_paise IS NULL
  AND (allergens IS NULL OR allergens = '{}'::text[]);

import type { Pool } from 'pg';
import type { DishFilter, DishRow, RestaurantFilter, RestaurantRow } from './catalog.types.js';

export async function findRestaurants(
  pool: Pool,
  filter: RestaurantFilter = {}
): Promise<RestaurantRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter.city !== undefined) {
    params.push(filter.city);
    conditions.push(`LOWER(city) = LOWER($${params.length})`);
  }
  if (filter.cuisine !== undefined) {
    params.push(filter.cuisine);
    conditions.push(`LOWER(cuisine) = LOWER($${params.length})`);
  }
  if (filter.isOpen !== undefined) {
    params.push(filter.isOpen);
    conditions.push(`is_open = $${params.length}`);
  }
  if (filter.priceBand !== undefined) {
    params.push(filter.priceBand);
    conditions.push(`price_band = $${params.length}`);
  }
  if (filter.query !== undefined && filter.query.trim().length > 0) {
    params.push(`%${filter.query.trim()}%`);
    conditions.push(`(name ILIKE $${params.length} OR cuisine ILIKE $${params.length})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = filter.limit ?? 120;
  const offset = filter.offset ?? 0;

  params.push(limit);
  const limitParam = `$${params.length}`;
  params.push(offset);
  const offsetParam = `$${params.length}`;

  const sql = `
    SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    ${whereClause}
    ORDER BY rating DESC, id ASC
    LIMIT ${limitParam} OFFSET ${offsetParam}
  `;

  const result = await pool.query<RestaurantRow>(sql, params);
  return result.rows;
}

export async function findRestaurantById(
  pool: Pool,
  id: string
): Promise<RestaurantRow | null> {
  const result = await pool.query<RestaurantRow>(
    `
    SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    WHERE id = $1
    `,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function findDishes(pool: Pool, filter: DishFilter = {}): Promise<DishRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter.restaurantId !== undefined) {
    params.push(filter.restaurantId);
    conditions.push(`restaurant_id = $${params.length}`);
  }

  if (filter.diet === 'jain') {
    conditions.push(`veg_type = 'veg' AND jain_friendly = TRUE`);
  } else if (filter.diet === 'veg') {
    conditions.push(`veg_type = 'veg'`);
  } else if (filter.diet === 'eggetarian') {
    conditions.push(`veg_type IN ('veg', 'egg')`);
  }
  // 'nonveg' or undefined allows all three veg_type values

  // Fail closed when user has any allergen restrictions:
  // dishes with NULL or malformed allergens are always excluded.
  if (filter.excludedAllergens !== undefined && filter.excludedAllergens.length > 0) {
    params.push([...filter.excludedAllergens]);
    conditions.push(
      `allergens IS NOT NULL AND array_position(allergens, NULL) IS NULL AND NOT (allergens && $${params.length}::text[])`
    );
  }

  if (filter.maxPricePaise !== undefined) {
    params.push(filter.maxPricePaise);
    conditions.push(`price_paise <= $${params.length}`);
  }
  if (filter.minSpice !== undefined) {
    params.push(filter.minSpice);
    conditions.push(`spice_level >= $${params.length}`);
  }
  if (filter.maxSpice !== undefined) {
    params.push(filter.maxSpice);
    conditions.push(`spice_level <= $${params.length}`);
  }
  if (filter.maxPrepMinutes !== undefined) {
    params.push(filter.maxPrepMinutes);
    conditions.push(`prep_minutes <= $${params.length}`);
  }
  if (filter.query !== undefined && filter.query.trim().length > 0) {
    params.push(`%${filter.query.trim()}%`);
    conditions.push(`name ILIKE $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = filter.limit ?? 100;
  const offset = filter.offset ?? 0;

  params.push(limit);
  const limitParam = `$${params.length}`;
  params.push(offset);
  const offsetParam = `$${params.length}`;

  const sql = `
    SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating
    FROM dishes
    ${whereClause}
    ORDER BY rating DESC, id ASC
    LIMIT ${limitParam} OFFSET ${offsetParam}
  `;

  const result = await pool.query<DishRow>(sql, params);
  return result.rows;
}

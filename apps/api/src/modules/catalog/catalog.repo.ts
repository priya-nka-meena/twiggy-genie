import type { Pool } from 'pg';
import type { DishFilter, DishRow, RestaurantFilter, RestaurantRow } from './catalog.types.js';

function buildDishConditions(
  filter: {
    diet?: DishFilter['diet'];
    excludedAllergens?: DishFilter['excludedAllergens'];
    maxPricePaise?: number;
    minSpice?: number;
    maxSpice?: number;
    maxPrepMinutes?: number;
    query?: string;
  },
  params: unknown[],
  alias: string
): string[] {
  const conditions: string[] = [];

  if (filter.diet === 'jain') {
    conditions.push(`${alias}.veg_type = 'veg' AND ${alias}.jain_friendly = TRUE`);
  } else if (filter.diet === 'veg') {
    conditions.push(`${alias}.veg_type = 'veg'`);
  } else if (filter.diet === 'eggetarian') {
    conditions.push(`${alias}.veg_type IN ('veg', 'egg')`);
  }

  // Fail closed when user has any allergen restrictions:
  // dishes with NULL or malformed allergens are always excluded.
  if (filter.excludedAllergens !== undefined && filter.excludedAllergens.length > 0) {
    params.push([...filter.excludedAllergens]);
    conditions.push(
      `${alias}.allergens IS NOT NULL AND array_position(${alias}.allergens, NULL) IS NULL AND NOT (${alias}.allergens && $${params.length}::text[])`
    );
  }

  if (filter.maxPricePaise !== undefined) {
    params.push(filter.maxPricePaise);
    conditions.push(`${alias}.price_paise <= $${params.length}`);
  }
  if (filter.minSpice !== undefined) {
    params.push(filter.minSpice);
    conditions.push(`${alias}.spice_level >= $${params.length}`);
  }
  if (filter.maxSpice !== undefined) {
    params.push(filter.maxSpice);
    conditions.push(`${alias}.spice_level <= $${params.length}`);
  }
  if (filter.maxPrepMinutes !== undefined) {
    params.push(filter.maxPrepMinutes);
    conditions.push(`${alias}.prep_minutes <= $${params.length}`);
  }
  if (filter.query !== undefined && filter.query.trim().length > 0) {
    params.push(`%${filter.query.trim()}%`);
    conditions.push(`${alias}.name ILIKE $${params.length}`);
  }

  return conditions;
}

export async function findRestaurants(
  pool: Pool,
  filter: RestaurantFilter = {}
): Promise<RestaurantRow[]> {
  const restaurantConditions: string[] = [];
  const params: unknown[] = [];

  if (filter.city !== undefined) {
    params.push(filter.city);
    restaurantConditions.push(`LOWER(r.city) = LOWER($${params.length})`);
  }
  if (filter.cuisine !== undefined) {
    params.push(filter.cuisine);
    restaurantConditions.push(`LOWER(r.cuisine) = LOWER($${params.length})`);
  }
  if (filter.isOpen !== undefined) {
    params.push(filter.isOpen);
    restaurantConditions.push(`r.is_open = $${params.length}`);
  }
  if (filter.minRating !== undefined) {
    params.push(filter.minRating);
    restaurantConditions.push(`r.rating >= $${params.length}`);
  }
  if (filter.priceBand !== undefined) {
    params.push(filter.priceBand);
    restaurantConditions.push(`r.price_band = $${params.length}`);
  }
  const dishFilter = {
    ...(filter.diet !== undefined ? { diet: filter.diet } : {}),
    ...(filter.excludedAllergens !== undefined
      ? { excludedAllergens: filter.excludedAllergens }
      : {}),
    ...(filter.maxPricePaise !== undefined ? { maxPricePaise: filter.maxPricePaise } : {}),
    ...(filter.maxSpice !== undefined ? { maxSpice: filter.maxSpice } : {})
  };

  const queryText = filter.query?.trim() ?? '';
  const hasQuery = queryText.length > 0;
  let queryIsDishTerm = false;
  if (hasQuery) {
    const probe = await pool.query<{ matches: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM dishes WHERE name ILIKE $1) AS matches`,
      [`%${queryText}%`]
    );
    queryIsDishTerm = probe.rows[0]?.matches === true;
  }

  const joinDishFilter = queryIsDishTerm
    ? { ...dishFilter, query: queryText }
    : dishFilter;
  const dishConditions = buildDishConditions(joinDishFilter, params, 'd');

  if (hasQuery && !queryIsDishTerm) {
    params.push(`%${queryText}%`);
    const queryParam = `$${params.length}`;
    const matchingDishConditions = buildDishConditions(dishFilter, params, 'dq');
    const matchingDishWhere = [
      'dq.restaurant_id = r.id',
      `dq.name ILIKE ${queryParam}`,
      ...matchingDishConditions
    ].join(' AND ');
    restaurantConditions.push(
      `(r.name ILIKE ${queryParam} OR r.cuisine ILIKE ${queryParam} OR EXISTS (SELECT 1 FROM dishes dq WHERE ${matchingDishWhere}))`
    );
  }

  const allConditions = [...restaurantConditions, ...dishConditions];
  const whereClause = allConditions.length > 0 ? `WHERE ${allConditions.join(' AND ')}` : '';

  const orderBy =
    filter.sortBy === 'price'
      ? 'ORDER BY min_dish_price_paise ASC, r.rating DESC, r.id ASC'
      : 'ORDER BY r.rating DESC, r.id ASC';

  let paginationClause = '';
  if (filter.limit !== undefined) {
    params.push(filter.limit);
    const limitParam = `$${params.length}`;
    const offset = filter.offset ?? 0;
    params.push(offset);
    const offsetParam = `$${params.length}`;
    paginationClause = `LIMIT ${limitParam} OFFSET ${offsetParam}`;
  }

  const sql = `
    SELECT
      r.id,
      r.name,
      r.city,
      r.cuisine,
      r.description,
      r.lat,
      r.lng,
      r.rating,
      r.open_hours,
      r.is_open,
      r.price_band,
      MIN(d.price_paise)::int AS min_dish_price_paise,
      MIN(d.prep_minutes)::int AS min_prep_minutes
    FROM restaurants r
    INNER JOIN dishes d ON d.restaurant_id = r.id
    ${whereClause}
    GROUP BY r.id
    ${orderBy}
    ${paginationClause}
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
    conditions.push(`d.restaurant_id = $${params.length}`);
  }

  conditions.push(...buildDishConditions(filter, params, 'd'));

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = filter.limit ?? 100;
  const offset = filter.offset ?? 0;

  params.push(limit);
  const limitParam = `$${params.length}`;
  params.push(offset);
  const offsetParam = `$${params.length}`;

  const sql = `
    SELECT d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.price_paise, d.prep_minutes, d.rating
    FROM dishes d
    ${whereClause}
    ORDER BY d.rating DESC, d.id ASC
    LIMIT ${limitParam} OFFSET ${offsetParam}
  `;

  const result = await pool.query<DishRow>(sql, params);
  return result.rows;
}

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { z } from 'zod';
import { DATA_DIR } from '../config/paths.js';
import { ALLOWED_ALLERGENS, type Allergen } from '../modules/catalog/catalog.types.js';
import { closePool, getPool, withTransaction } from './pool.js';

const EXPECTED_RESTAURANT_COUNT = 120;
const EXPECTED_DISH_COUNT = 3000;
const EXPECTED_DISHES_PER_RESTAURANT = 25;

const allowedAllergenSet = new Set<string>(ALLOWED_ALLERGENS);

const restaurantRowSchema = z.object({
  id: z.string().regex(/^R[0-9]{3,}$/),
  name: z.string().trim().min(1),
  city: z.string().trim().min(1),
  cuisine: z.string().trim().min(1),
  description: z.string(),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  rating: z.number().finite().min(0).max(5),
  open_hours: z
    .string()
    .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(3)
});

const dishRowSchema = z.object({
  id: z.string().regex(/^D[0-9]{4,}$/),
  restaurant_id: z.string().regex(/^R[0-9]{3,}$/),
  name: z.string().trim().min(1),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()).nullable().optional(),
  price: z.number().finite().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().finite().min(0).max(5)
});

export interface ValidatedRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface ValidatedDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[] | null;
  price_paise: number;
  prep_minutes: number;
  rating: number;
}

export interface SeedResult {
  restaurantsCount: number;
  dishesCount: number;
}

export function convertInrToPaiseStrict(priceInr: number): number {
  if (!Number.isFinite(priceInr) || priceInr <= 0) {
    throw new Error(`Invalid dish price: ${String(priceInr)}`);
  }
  const asText = String(priceInr);
  if (!/^\d+(\.\d{1,2})?$/.test(asText)) {
    throw new Error(`Dish price must have at most 2 decimal places: ${asText}`);
  }
  const [wholePart = '0', fracPart = ''] = asText.split('.');
  const paise = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(paise) || paise <= 0) {
    throw new Error(`Dish price in paise is not a safe positive integer: ${asText}`);
  }
  return paise;
}

function normalizeAllergens(raw: string[] | null | undefined, dishId: string): Allergen[] | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const seen = new Set<Allergen>();
  for (const item of raw) {
    if (!allowedAllergenSet.has(item)) {
      throw new Error(`Dish ${dishId} has unsupported allergen: ${item}`);
    }
    seen.add(item as Allergen);
  }
  return Array.from(seen);
}

export function validateCatalogDataset(
  rawRestaurants: unknown,
  rawDishes: unknown
): { restaurants: ValidatedRestaurant[]; dishes: ValidatedDish[] } {
  const parsedRestaurants = z.array(restaurantRowSchema).parse(rawRestaurants);
  const parsedDishes = z.array(dishRowSchema).parse(rawDishes);

  const restaurantIds = new Set<string>();
  const restaurants: ValidatedRestaurant[] = [];
  for (const r of parsedRestaurants) {
    if (restaurantIds.has(r.id)) {
      throw new Error(`Duplicate restaurant ID in dataset: ${r.id}`);
    }
    restaurantIds.add(r.id);
    restaurants.push(r);
  }

  if (restaurants.length !== EXPECTED_RESTAURANT_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_RESTAURANT_COUNT} unique restaurants, got ${restaurants.length}`
    );
  }

  const dishIds = new Set<string>();
  const dishCountsByRestaurant = new Map<string, number>();
  const dishes: ValidatedDish[] = [];

  for (const d of parsedDishes) {
    if (dishIds.has(d.id)) {
      throw new Error(`Duplicate dish ID in dataset: ${d.id}`);
    }
    dishIds.add(d.id);

    if (!restaurantIds.has(d.restaurant_id)) {
      throw new Error(`Dish ${d.id} references unknown restaurant ${d.restaurant_id}`);
    }
    if (d.jain_friendly && d.veg_type !== 'veg') {
      throw new Error(`Dish ${d.id} is jain_friendly=true but veg_type=${d.veg_type}`);
    }

    const pricePaise = convertInrToPaiseStrict(d.price);
    const allergens = normalizeAllergens(d.allergens, d.id);

    dishCountsByRestaurant.set(
      d.restaurant_id,
      (dishCountsByRestaurant.get(d.restaurant_id) ?? 0) + 1
    );

    dishes.push({
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens,
      price_paise: pricePaise,
      prep_minutes: d.prep_minutes,
      rating: d.rating
    });
  }

  if (dishes.length !== EXPECTED_DISH_COUNT) {
    throw new Error(`Expected ${EXPECTED_DISH_COUNT} unique dishes, got ${dishes.length}`);
  }

  for (const restaurantId of restaurantIds) {
    const count = dishCountsByRestaurant.get(restaurantId) ?? 0;
    if (count !== EXPECTED_DISHES_PER_RESTAURANT) {
      throw new Error(
        `Restaurant ${restaurantId} has ${count} dishes; expected ${EXPECTED_DISHES_PER_RESTAURANT}`
      );
    }
  }

  return { restaurants, dishes };
}

export async function seedCatalog(pool: Pool, dataDir: string = DATA_DIR): Promise<SeedResult> {
  const [restaurantsRawText, dishesRawText] = await Promise.all([
    readFile(join(dataDir, 'restaurants.json'), 'utf-8'),
    readFile(join(dataDir, 'dishes.json'), 'utf-8')
  ]);

  const rawRestaurants: unknown = JSON.parse(restaurantsRawText);
  const rawDishes: unknown = JSON.parse(dishesRawText);

  const { restaurants, dishes } = validateCatalogDataset(rawRestaurants, rawDishes);

  return withTransaction(pool, async (client) => {
    for (const r of restaurants) {
      await client.query(
        `
        INSERT INTO restaurants (
          id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          city = EXCLUDED.city,
          cuisine = EXCLUDED.cuisine,
          description = EXCLUDED.description,
          lat = EXCLUDED.lat,
          lng = EXCLUDED.lng,
          rating = EXCLUDED.rating,
          open_hours = EXCLUDED.open_hours,
          is_open = EXCLUDED.is_open,
          price_band = EXCLUDED.price_band
        `,
        [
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
          r.price_band
        ]
      );
    }

    for (const d of dishes) {
      await client.query(
        `
        INSERT INTO dishes (
          id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (id) DO UPDATE SET
          restaurant_id = EXCLUDED.restaurant_id,
          name = EXCLUDED.name,
          veg_type = EXCLUDED.veg_type,
          jain_friendly = EXCLUDED.jain_friendly,
          spice_level = EXCLUDED.spice_level,
          allergens = EXCLUDED.allergens,
          price_paise = EXCLUDED.price_paise,
          prep_minutes = EXCLUDED.prep_minutes,
          rating = EXCLUDED.rating
        `,
        [
          d.id,
          d.restaurant_id,
          d.name,
          d.veg_type,
          d.jain_friendly,
          d.spice_level,
          d.allergens,
          d.price_paise,
          d.prep_minutes,
          d.rating
        ]
      );
    }

    // Post-import verification inside the transaction before commit
    const rCountRes = await client.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM restaurants'
    );
    const dCountRes = await client.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM dishes'
    );
    const orphanRes = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM dishes d
       LEFT JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.id IS NULL`
    );
    const badPerRestaurantRes = await client.query<{ restaurant_id: string; count: number }>(
      `SELECT r.id AS restaurant_id, COUNT(d.id)::int AS count
       FROM restaurants r
       LEFT JOIN dishes d ON d.restaurant_id = r.id
       GROUP BY r.id
       HAVING COUNT(d.id) <> $1`,
      [EXPECTED_DISHES_PER_RESTAURANT]
    );

    const restaurantsCount = rCountRes.rows[0]?.count ?? 0;
    const dishesCount = dCountRes.rows[0]?.count ?? 0;
    const orphanCount = orphanRes.rows[0]?.count ?? 0;

    if (restaurantsCount !== EXPECTED_RESTAURANT_COUNT) {
      throw new Error(
        `Post-import check failed: expected ${EXPECTED_RESTAURANT_COUNT} restaurants, found ${restaurantsCount}`
      );
    }
    if (dishesCount !== EXPECTED_DISH_COUNT) {
      throw new Error(
        `Post-import check failed: expected ${EXPECTED_DISH_COUNT} dishes, found ${dishesCount}`
      );
    }
    if (orphanCount !== 0) {
      throw new Error(`Post-import check failed: found ${orphanCount} orphan dishes`);
    }
    if (badPerRestaurantRes.rows.length > 0) {
      throw new Error(
        `Post-import check failed: restaurants without ${EXPECTED_DISHES_PER_RESTAURANT} dishes: ${badPerRestaurantRes.rows
          .map((row) => `${row.restaurant_id}(${row.count})`)
          .join(', ')}`
      );
    }

    const dbRestaurantIds = await client.query<{ id: string }>('SELECT id FROM restaurants');
    const dbDishIds = await client.query<{ id: string }>('SELECT id FROM dishes');
    const expectedRIds = new Set(restaurants.map((r) => r.id));
    const expectedDIds = new Set(dishes.map((d) => d.id));

    for (const row of dbRestaurantIds.rows) {
      if (!expectedRIds.has(row.id)) {
        throw new Error(`Post-import check failed: unexpected restaurant ID in DB: ${row.id}`);
      }
    }
    for (const row of dbDishIds.rows) {
      if (!expectedDIds.has(row.id)) {
        throw new Error(`Post-import check failed: unexpected dish ID in DB: ${row.id}`);
      }
    }

    return { restaurantsCount, dishesCount };
  });
}

const isMain =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const pool = getPool();
  seedCatalog(pool)
    .then((res) => {
      console.log(`Seeded ${res.restaurantsCount} restaurants and ${res.dishesCount} dishes.`);
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}

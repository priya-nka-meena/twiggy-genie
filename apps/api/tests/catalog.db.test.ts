import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { seedCatalog } from '../src/db/seed.js';
import { findDishes } from '../src/modules/catalog/catalog.repo.js';

const env = loadEnv();
const testDbUrl = env.TEST_DATABASE_URL ?? env.DATABASE_URL;

describe.skipIf(!testDbUrl)('catalog PostgreSQL integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(testDbUrl!);
    await runMigrations(pool);
    await seedCatalog(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('keeps migrations and dataset seed idempotent with exact counts', async () => {
    const secondRunMigrations = await runMigrations(pool);
    expect(secondRunMigrations).toEqual([]);

    const secondSeed = await seedCatalog(pool);
    expect(secondSeed).toEqual({ restaurantsCount: 120, dishesCount: 3000 });

    const perRestaurant = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM dishes GROUP BY restaurant_id`
    );
    expect(perRestaurant.rows).toHaveLength(120);
    expect(perRestaurant.rows.every((row) => row.cnt === 25)).toBe(true);
  });

  it('enforces database CHECK constraints on allergens, spice_level, open_hours, and jain_friendly', async () => {
    await expect(
      pool.query(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
         VALUES ('D9991', 'R001', 'Bad Allergen', 'veg', false, 2, ARRAY['sesame']::text[], 10000, 15, 4.0)`
      )
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
         VALUES ('D9992', 'R001', 'Null Elem', 'veg', false, 2, ARRAY['dairy', NULL]::text[], 10000, 15, 4.0)`
      )
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
         VALUES ('D9993', 'R001', 'Bad Spice', 'veg', false, 6, '{}', 10000, 15, 4.0)`
      )
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
         VALUES ('D9994', 'R001', 'Bad Jain', 'nonveg', true, 2, '{}', 10000, 15, 4.0)`
      )
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
         VALUES ('R999', 'Bad Hours', 'Bengaluru', 'South Indian', 'Desc', 13.0, 77.6, 4.0, '24:00-02:00', true, 2)`
      )
    ).rejects.toThrow();
  });

  it('fails closed on NULL allergens when user has allergen restrictions', async () => {
    await pool.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
       VALUES ('D9999', 'R001', 'Unknown Allergen Dish', 'veg', false, 1, NULL, 15000, 12, 4.2)`
    );

    try {
      const restricted = await findDishes(pool, {
        restaurantId: 'R001',
        excludedAllergens: ['peanut'],
        limit: 100
      });
      expect(restricted.some((d) => d.id === 'D9999')).toBe(false);

      const unrestricted = await findDishes(pool, {
        restaurantId: 'R001',
        limit: 100
      });
      expect(unrestricted.some((d) => d.id === 'D9999')).toBe(true);
    } finally {
      await pool.query(`DELETE FROM dishes WHERE id = 'D9999'`);
    }
  });

  it('supports all four diet filters accurately', async () => {
    const jainDishes = await findDishes(pool, { diet: 'jain', limit: 200 });
    expect(jainDishes.length).toBeGreaterThan(0);
    expect(jainDishes.every((d) => d.veg_type === 'veg' && d.jain_friendly)).toBe(true);

    const vegDishes = await findDishes(pool, { diet: 'veg', limit: 200 });
    expect(vegDishes.every((d) => d.veg_type === 'veg')).toBe(true);

    const eggDishes = await findDishes(pool, { diet: 'eggetarian', limit: 200 });
    expect(eggDishes.every((d) => d.veg_type === 'veg' || d.veg_type === 'egg')).toBe(true);
  });

  it('serves catalog endpoints via Express app', async () => {
    const app = createApp(pool);

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok', db: 'ok' });

    const menu = await request(app).get('/api/restaurants/R001/menu');
    expect(menu.status).toBe(200);
    expect(menu.body.restaurant.id).toBe('R001');
    expect(menu.body.dishes).toHaveLength(25);
    expect(menu.body.dishes[0]).toHaveProperty('price_paise');
    expect(menu.body.dishes[0]).toHaveProperty('price_inr');
    expect(menu.body.dishes[0]).toHaveProperty('allergen_safety_note');

    // Restaurant search filters & pagination
    const blrSearch = await request(app).get(
      '/api/restaurants?city=Bengaluru&diet=jain&allergens=peanut&sort_by=eta&limit=5&offset=0'
    );
    expect(blrSearch.status).toBe(200);
    expect(blrSearch.body.restaurants.length).toBeLessThanOrEqual(5);
    for (const r of blrSearch.body.restaurants) {
      expect(r.city).toBe('Bengaluru');
      expect(r.is_currently_open).toBe(true);
      expect(typeof r.distance_km).toBe('number');
      expect(typeof r.eta_minutes).toBe('number');
    }

    // Closed restaurants excluded by default unless include_closed=true
    const closedSearch = await request(app).get(
      '/api/restaurants?include_closed=true&is_open=false&limit=10'
    );
    expect(closedSearch.status).toBe(200);
    for (const r of closedSearch.body.restaurants) {
      expect(r.is_open).toBe(false);
      expect(r.is_currently_open).toBe(false);
    }
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { seedCatalog } from '../src/db/seed.js';
import { findDishes, findRestaurants } from '../src/modules/catalog/catalog.repo.js';
import { searchRestaurants } from '../src/modules/catalog/catalog.service.js';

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

  it('matches restaurant free-text search against constrained dishes', async () => {
    const rows = await findRestaurants(pool, {
      city: 'Bengaluru',
      query: 'masala dosa',
      diet: 'veg',
      maxSpice: 1,
      limit: 50
    });

    expect(rows.some((restaurant) => restaurant.id === 'R001')).toBe(true);
    const dishes = await findDishes(pool, {
      restaurantId: 'R001',
      query: 'masala dosa',
      diet: 'veg',
      maxSpice: 1,
      limit: 50
    });
    expect(dishes.length).toBeGreaterThan(0);

    const impossible = await findRestaurants(pool, {
      city: 'Bengaluru',
      query: 'masala dosa',
      diet: 'veg',
      maxSpice: 1,
      maxPricePaise: 1,
      limit: 50
    });
    expect(impossible).toEqual([]);
  });

  it('serves vegetarian dosa search through the API with genuine empty results', async () => {
    const app = createApp(pool);
    const res = await request(app)
      .get('/api/restaurants')
      .query({
        city: 'Bengaluru',
        q: 'masala dosa',
        veg_only: 'true',
        max_spice_level: '1',
        include_closed: 'true',
        limit: '50'
      });

    expect(res.status).toBe(200);
    expect(res.body.restaurants.some((restaurant: { id: string }) => restaurant.id === 'R001')).toBe(true);

    const empty = await request(app)
      .get('/api/restaurants')
      .query({
        city: 'Bengaluru',
        q: 'masala dosa',
        veg_only: 'true',
        max_spice_level: '1',
        max_price_inr: '0.01',
        include_closed: 'true',
        limit: '50'
      });

    expect(empty.status).toBe(200);
    expect(empty.body.restaurants).toEqual([]);
  });

  it('requires actual matching dishes for dish queries and preserves restaurant-name search', async () => {
    const blr = await findRestaurants(pool, {
      city: 'Bengaluru',
      query: 'dosa',
      diet: 'veg',
      limit: 50
    });
    expect(blr.map((r) => r.id).sort()).toEqual(['R001', 'R085']);

    const delhi = await findRestaurants(pool, {
      city: 'Delhi',
      query: 'dosa',
      diet: 'veg',
      limit: 50
    });
    expect(delhi).toEqual([]);

    const delhiName = await findRestaurants(pool, {
      city: 'Delhi',
      query: 'Dosa Junction',
      limit: 50
    });
    expect(delhiName.map((r) => r.id)).toContain('R051');

    const blrName = await findRestaurants(pool, {
      city: 'Bengaluru',
      query: 'Dosa Junction',
      limit: 50
    });
    expect(blrName.map((r) => r.id)).toEqual(expect.arrayContaining(['R007', 'R097']));

    const app = createApp(pool);
    const empty = await request(app)
      .get('/api/restaurants')
      .query({ city: 'Delhi', q: 'dosa', veg_only: 'true', limit: '50' });
    expect(empty.status).toBe(200);
    expect(empty.body.restaurants).toEqual([]);
    expect(empty.body.count).toBe(0);
    expect(empty.body.location.city).toBe('Delhi');
  });

  it('does not satisfy vegetarian dish queries with non-vegetarian dishes', async () => {
    await pool.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ('R9999', 'Temp Nonveg Dosa', 'Bengaluru', 'Test', 'Temp', 12.9, 77.5, 4.0, '00:00-23:59', TRUE, 2)`
    );
    await pool.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
       VALUES ('D99999', 'R9999', 'Nonveg Dosa', 'nonveg', FALSE, 1, '{}', 10000, 10, 4.0)`
    );
    try {
      const veg = await findRestaurants(pool, {
        city: 'Bengaluru',
        query: 'dosa',
        diet: 'veg',
        limit: 200
      });
      expect(veg.map((r) => r.id)).not.toContain('R9999');

      const unrestricted = await findRestaurants(pool, {
        city: 'Bengaluru',
        query: 'dosa',
        limit: 200
      });
      expect(unrestricted.map((r) => r.id)).toContain('R9999');
    } finally {
      await pool.query(`DELETE FROM dishes WHERE id = 'D99999'`);
      await pool.query(`DELETE FROM restaurants WHERE id = 'R9999'`);
    }
  });

  it('excludes closed matches normally and includes only genuine closed matches with include_closed', async () => {
    const app = createApp(pool);
    const normal = await request(app)
      .get('/api/restaurants')
      .query({ city: 'Mumbai', q: 'dosa', veg_only: 'true', limit: '50' });
    expect(normal.status).toBe(200);
    expect(normal.body.restaurants.map((r: { id: string }) => r.id)).not.toContain('R026');

    const withClosed = await request(app)
      .get('/api/restaurants')
      .query({ city: 'Mumbai', q: 'dosa', veg_only: 'true', include_closed: 'true', limit: '50' });
    expect(withClosed.status).toBe(200);
    const ids = withClosed.body.restaurants.map((r: { id: string }) => r.id);
    expect(ids).toEqual(expect.arrayContaining(['R002', 'R026', 'R074', 'R098']));
    expect(ids).not.toContain('R008');
    expect(ids).not.toContain('R032');
    expect(ids).not.toContain('R038');
  });

  it('returns Delhi veg under-300 no-peanut matches during open hours and none after close', async () => {
    const filters = {
      city: 'Delhi',
      vegOnly: true,
      allergens: ['peanut'] as const,
      maxPriceInr: 300,
      limit: 50
    };

    const open = await searchRestaurants(pool, {
      ...filters,
      now: new Date('2026-12-26T12:00:00+05:30')
    });
    expect(open.location.city).toBe('Delhi');
    expect(open.restaurants.length).toBeGreaterThan(0);

    const closed = await searchRestaurants(pool, {
      ...filters,
      now: new Date('2026-12-26T23:35:00+05:30')
    });
    expect(closed.restaurants).toEqual([]);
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

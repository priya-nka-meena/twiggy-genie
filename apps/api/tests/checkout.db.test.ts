import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { seedCatalog } from '../src/db/seed.js';

const env = loadEnv();
const testDbUrl = env.TEST_DATABASE_URL ?? env.DATABASE_URL;
const APP_NOW = new Date('2026-12-21T06:00:00Z');

describe.skipIf(!testDbUrl)('checkout PostgreSQL integration', () => {
  let pool: Pool;
  const createdUserIds: string[] = [];
  const createdDishIds: string[] = [];
  const createdRestaurantIds: string[] = [];

  beforeAll(async () => {
    pool = createPool(testDbUrl!);
    await runMigrations(pool);
    await seedCatalog(pool);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    if (createdDishIds.length > 0) {
      await pool.query('DELETE FROM dishes WHERE id = ANY($1::text[])', [createdDishIds]);
    }
    if (createdRestaurantIds.length > 0) {
      await pool.query('DELETE FROM restaurants WHERE id = ANY($1::text[])', [createdRestaurantIds]);
    }
    await pool.end();
  });

  async function createTestUser(opts: {
    diet?: 'veg' | 'eggetarian' | 'jain' | 'nonveg';
    allergens?: string[];
    max_spice_level?: number;
    default_budget_paise?: number | null;
  } = {}) {
    const app = createApp(pool, { now: () => APP_NOW });
    const res = await request(app).post('/api/auth/signup').send({
      email: `checkout-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
      password: 'StrongPassword123!',
      full_name: 'Checkout Test User',
      diet: opts.diet ?? 'nonveg',
      allergens: opts.allergens ?? [],
      max_spice_level: opts.max_spice_level ?? 5,
      default_budget_paise: opts.default_budget_paise ?? null
    });
    expect(res.status).toBe(201);
    const userId = res.body.user.id as string;
    createdUserIds.push(userId);
    return { token: res.body.token as string, userId };
  }

  async function createTestRestaurant(id: string, opts: { isOpen?: boolean; openHours?: string } = {}) {
    await pool.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ($1, $2, 'Bengaluru', 'Test Cuisine', 'Deterministic checkout test restaurant', 12.9716, 77.5946, 4.0, $3, $4, 2)`,
      [id, `Checkout Test Restaurant ${id}`, opts.openHours ?? '10:00-23:00', opts.isOpen ?? true]
    );
    createdRestaurantIds.push(id);
  }

  async function createTestDish(
    id: string,
    restaurantId: string,
    opts: {
      vegType?: 'veg' | 'egg' | 'nonveg';
      jainFriendly?: boolean;
      spiceLevel?: number;
      allergens?: string[] | null;
      pricePaise?: number;
    } = {}
  ) {
    const allergens = opts.allergens === undefined ? [] : opts.allergens;
    await pool.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 10, 4.0)`,
      [
        id,
        restaurantId,
        `Checkout Test Dish ${id}`,
        opts.vegType ?? 'veg',
        opts.jainFriendly ?? true,
        opts.spiceLevel ?? 1,
        allergens,
        opts.pricePaise ?? 10000
      ]
    );
    createdDishIds.push(id);
  }

  it('creates a checkout preview with server-side integer-paise totals and leaves the cart unchanged', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9801';
    const dishA = 'D9801';
    const dishB = 'D9802';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishA, restaurantId, { pricePaise: 10000 });
    await createTestDish(dishB, restaurantId, { pricePaise: 20000 });
    const auth = { Authorization: `Bearer ${user.token}` };

    const addA = await request(app).post('/api/cart/items').set(auth).send({ dish_id: dishA, quantity: 2 });
    expect(addA.status).toBe(200);
    const addB = await request(app).post('/api/cart/items').set(auth).send({ dish_id: dishB, quantity: 1 });
    expect(addB.status).toBe(200);
    expect(addB.body.cart.version).toBe(3);

    const previewRes = await request(app).post('/api/checkout/preview').set(auth);
    expect(previewRes.status).toBe(201);
    const preview = previewRes.body.preview;
    expect(preview.cart_id).toBe(addB.body.cart.id);
    expect(preview.cart_version).toBe(3);
    expect(preview.restaurant.id).toBe(restaurantId);
    expect(preview.items).toHaveLength(2);
    expect(preview.item_count).toBe(3);
    expect(preview.subtotal_paise).toBe(40000);
    expect(preview.delivery_fee_paise).toBe(4000);
    expect(preview.tax_paise).toBe(2000);
    expect(preview.other_charges_paise).toBe(0);
    expect(preview.total_paise).toBe(46000);
    expect(preview.total_inr).toBe(460);
    expect(preview.high_value_acknowledgement_required).toBe(false);
    expect(new Date(preview.expires_at).getTime()).toBe(APP_NOW.getTime() + 10 * 60_000);

    const cartAfter = await request(app).get('/api/cart').set(auth);
    expect(cartAfter.status).toBe(200);
    expect(cartAfter.body.cart.version).toBe(3);
    expect(cartAfter.body.cart.items).toHaveLength(2);
    expect(cartAfter.body.cart.subtotal_paise).toBe(40000);
  });

  it('rejects checkout preview for an empty cart', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const auth = { Authorization: `Bearer ${user.token}` };

    const res = await request(app).post('/api/checkout/preview').set(auth);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('EMPTY_CART');
  });

  it('revalidates profile guardrails when creating a checkout preview', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ diet: 'nonveg', allergens: [], max_spice_level: 5 });
    const restaurantId = 'R9802';
    const nonJainDish = 'D9803';
    const jainDish = 'D9804';
    await createTestRestaurant(restaurantId);
    await createTestDish(nonJainDish, restaurantId, { vegType: 'veg', jainFriendly: false });
    await createTestDish(jainDish, restaurantId, { vegType: 'veg', jainFriendly: true });
    const auth = { Authorization: `Bearer ${user.token}` };

    const added = await request(app).post('/api/cart/items').set(auth).send({ dish_id: nonJainDish, quantity: 1 });
    expect(added.status).toBe(200);

    await pool.query(`UPDATE user_profiles SET diet = 'jain' WHERE user_id = $1`, [user.userId]);

    const previewRes = await request(app).post('/api/checkout/preview').set(auth);
    expect(previewRes.status).toBe(422);
    expect(previewRes.body.code).toBe('GUARDRAIL_VIOLATION');
    expect(
      previewRes.body.violations?.some((v: { code: string }) => v.code === 'DIET_VIOLATION')
    ).toBe(true);

    const previewCount = await pool.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM checkout_previews WHERE user_id = $1',
      [user.userId]
    );
    expect(previewCount.rows[0]!.count).toBe(0);
  });

  it('rejects checkout preview when item price is under budget but final total exceeds it', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: null });
    const restaurantId = 'R9803';
    const dishId = 'D9805';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 28600 });
    const auth = { Authorization: `Bearer ${user.token}` };

    const added = await request(app).post('/api/cart/items').set(auth).send({ dish_id: dishId, quantity: 1 });
    expect(added.status).toBe(200);

    await pool.query(`UPDATE user_profiles SET default_budget_paise = 30000 WHERE user_id = $1`, [user.userId]);

    const previewRes = await request(app).post('/api/checkout/preview').set(auth);
    expect(previewRes.status).toBe(422);
    expect(previewRes.body.code).toBe('GUARDRAIL_VIOLATION');
    expect(
      previewRes.body.violations?.some((v: { code: string }) => v.code === 'BUDGET_EXCEEDED')
    ).toBe(true);

    const previewCount = await pool.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM checkout_previews WHERE user_id = $1',
      [user.userId]
    );
    expect(previewCount.rows[0]!.count).toBe(0);
  });

  it('rejects cart quantity increases that push the final checkout total over budget', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: 30000 });
    const restaurantId = 'R9804';
    const dishId = 'D9806';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 10000 });
    const auth = { Authorization: `Bearer ${user.token}` };

    const added = await request(app).post('/api/cart/items').set(auth).send({ dish_id: dishId, quantity: 1 });
    expect(added.status).toBe(200);
    const itemId = added.body.cart.items[0].id as string;

    const qty2 = await request(app).patch(`/api/cart/items/${itemId}`).set(auth).send({ quantity: 2 });
    expect(qty2.status).toBe(200);
    expect(qty2.body.cart.subtotal_paise).toBe(20000);

    const qty3 = await request(app).patch(`/api/cart/items/${itemId}`).set(auth).send({ quantity: 3 });
    expect(qty3.status).toBe(422);
    expect(qty3.body.code).toBe('GUARDRAIL_VIOLATION');
    expect(
      qty3.body.violations?.some((v: { code: string }) => v.code === 'BUDGET_EXCEEDED')
    ).toBe(true);

    const cartAfter = await request(app).get('/api/cart').set(auth);
    expect(cartAfter.body.cart.items[0].quantity).toBe(2);
    expect(cartAfter.body.cart.subtotal_paise).toBe(20000);
  });

  it('rejects cart additions when delivery fees and taxes push the final total over budget', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: 30000 });
    const restaurantId = 'R9805';
    const dishId = 'D9807';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 25000 });
    const auth = { Authorization: `Bearer ${user.token}` };

    const added = await request(app).post('/api/cart/items').set(auth).send({ dish_id: dishId, quantity: 1 });
    expect(added.status).toBe(422);
    expect(added.body.code).toBe('GUARDRAIL_VIOLATION');
    expect(
      added.body.violations?.some((v: { code: string }) => v.code === 'BUDGET_EXCEEDED')
    ).toBe(true);
  });

  it('allows a cart and checkout preview within budget after fees and taxes', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: 30000 });
    const restaurantId = 'R9806';
    const dishId = 'D9808';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 20000 });
    const auth = { Authorization: `Bearer ${user.token}` };

    const added = await request(app).post('/api/cart/items').set(auth).send({ dish_id: dishId, quantity: 1 });
    expect(added.status).toBe(200);

    const previewRes = await request(app).post('/api/checkout/preview').set(auth);
    expect(previewRes.status).toBe(201);
    expect(previewRes.body.preview.subtotal_paise).toBe(20000);
    expect(previewRes.body.preview.total_paise).toBe(25000);
    expect(previewRes.body.preview.total_paise).toBeLessThanOrEqual(30000);
  });

  it('creates a checkout preview above the high-value threshold with acknowledgement required', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: null });
    const restaurantId = 'R9807';
    const dishId = 'D9809';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 150000 });
    const auth = { Authorization: `Bearer ${user.token}` };

    const added = await request(app).post('/api/cart/items').set(auth).send({ dish_id: dishId, quantity: 2 });
    expect(added.status).toBe(200);

    const previewRes = await request(app).post('/api/checkout/preview').set(auth);
    expect(previewRes.status).toBe(201);
    expect(previewRes.body.preview.subtotal_paise).toBe(300000);
    expect(previewRes.body.preview.total_paise).toBeGreaterThan(200000);
    expect(previewRes.body.preview.high_value_acknowledgement_required).toBe(true);
  });
});

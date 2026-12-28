import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { seedCatalog } from '../src/db/seed.js';
import { addCartItem } from '../src/modules/cart/cart.service.js';

const env = loadEnv();
const testDbUrl = env.TEST_DATABASE_URL ?? env.DATABASE_URL;

describe.skipIf(!testDbUrl)('persistent cart PostgreSQL integration', () => {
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
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const res = await request(app).post('/api/auth/signup').send({
      email: `cart-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
      password: 'StrongPassword123!',
      full_name: 'Cart Test User',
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

  async function createTestRestaurant(
    id: string,
    opts: { isOpen?: boolean; openHours?: string } = {}
  ) {
    await pool.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ($1, $2, 'Bengaluru', 'Test Cuisine', 'Deterministic cart test restaurant', 12.9716, 77.5946, 4.0, $3, $4, 2)`,
      [id, `Cart Test Restaurant ${id}`, opts.openHours ?? '10:00-23:00', opts.isOpen ?? true]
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
        `Cart Test Dish ${id}`,
        opts.vegType ?? 'veg',
        opts.jainFriendly ?? true,
        opts.spiceLevel ?? 1,
        allergens,
        opts.pricePaise ?? 10000
      ]
    );
    createdDishIds.push(id);
  }

  it('returns an empty cart, enforces ownership, and supports add/merge/remove/clear with version increments', async () => {
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const userA = await createTestUser();
    const userB = await createTestUser();

    // Pick a dish from an open restaurant (find two dishes from same open restaurant and one from another)
    const openRests = await pool.query<{ id: string }>(
      `SELECT id FROM restaurants WHERE is_open = true AND open_hours = '10:00-23:00' ORDER BY id ASC LIMIT 2`
    );
    const r1 = openRests.rows[0]!.id;
    const r2 = openRests.rows[1]!.id;

    const r1Dishes = await pool.query<{ id: string; price_paise: number }>(
      `SELECT id, price_paise FROM dishes WHERE restaurant_id = $1 AND price_paise <= 50000 ORDER BY id ASC LIMIT 2`,
      [r1]
    );
    const r2Dishes = await pool.query<{ id: string }>(
      `SELECT id FROM dishes WHERE restaurant_id = $1 AND price_paise <= 50000 ORDER BY id ASC LIMIT 1`,
      [r2]
    );

    const dish1 = r1Dishes.rows[0]!;
    const dish2 = r1Dishes.rows[1]!;
    const otherRestDish = r2Dishes.rows[0]!;

    // 1. Empty cart
    const emptyRes = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.cart.version).toBe(1);
    expect(emptyRes.body.cart.restaurant).toBeNull();
    expect(emptyRes.body.cart.items).toEqual([]);
    expect(emptyRes.body.cart.subtotal_paise).toBe(0);
    expect(emptyRes.body.cart.delivery_fee_paise).toBeNull();
    expect(emptyRes.body.cart.tax_paise).toBeNull();
    expect(emptyRes.body.cart.grand_total_paise).toBeNull();

    // 2. Quantity < 1 and > 20 rejected
    expect(
      (
        await request(app)
          .post('/api/cart/items')
          .set('Authorization', `Bearer ${userA.token}`)
          .send({ dish_id: dish1.id, quantity: 0 })
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/cart/items')
          .set('Authorization', `Bearer ${userA.token}`)
          .send({ dish_id: dish1.id, quantity: 21 })
      ).status
    ).toBe(400);

    // 3. Add dish (ignores any client-supplied price)
    const add1 = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dish_id: dish1.id, quantity: 2, price_paise: 1 });
    expect(add1.status).toBe(200);
    expect(add1.body.cart.version).toBe(2);
    expect(add1.body.cart.restaurant.id).toBe(r1);
    expect(add1.body.cart.items).toHaveLength(1);
    expect(add1.body.cart.items[0].quantity).toBe(2);
    expect(add1.body.cart.items[0].unit_price_paise).toBe(dish1.price_paise);
    expect(add1.body.cart.subtotal_paise).toBe(dish1.price_paise * 2);

    const item1Id = add1.body.cart.items[0].id as string;

    // 4. Adding same dish merges quantity instead of creating duplicate row
    const addAgain = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dish_id: dish1.id, quantity: 1 });
    expect(addAgain.status).toBe(200);
    expect(addAgain.body.cart.version).toBe(3);
    expect(addAgain.body.cart.items).toHaveLength(1);
    expect(addAgain.body.cart.items[0].quantity).toBe(3);
    expect(addAgain.body.cart.subtotal_paise).toBe(dish1.price_paise * 3);

    // 5. Adding dish from different restaurant is rejected (409)
    const diffRest = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dish_id: otherRestDish.id, quantity: 1 });
    expect(diffRest.status).toBe(409);
    expect(diffRest.body.code).toBe('DIFFERENT_RESTAURANT');

    // 6. User B cannot view or mutate User A's cart item
    const getB = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${userB.token}`);
    expect(getB.status).toBe(200);
    expect(getB.body.cart.items).toEqual([]);

    expect(
      (
        await request(app)
          .patch(`/api/cart/items/${item1Id}`)
          .set('Authorization', `Bearer ${userB.token}`)
          .send({ quantity: 5 })
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(`/api/cart/items/${item1Id}`)
          .set('Authorization', `Bearer ${userB.token}`)
      ).status
    ).toBe(404);

    // 7. Removing last item resets restaurant association
    const removeRes = await request(app)
      .delete(`/api/cart/items/${item1Id}`)
      .set('Authorization', `Bearer ${userA.token}`);
    expect(removeRes.status).toBe(200);
    expect(removeRes.body.cart.version).toBe(4);
    expect(removeRes.body.cart.restaurant).toBeNull();
    expect(removeRes.body.cart.items).toEqual([]);

    // 8. Now user A can add from r2, then clear cart
    const addR2 = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ dish_id: otherRestDish.id, quantity: 1 });
    expect(addR2.status).toBe(200);
    expect(addR2.body.cart.restaurant.id).toBe(r2);

    const clearRes = await request(app)
      .delete('/api/cart')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(clearRes.status).toBe(200);
    expect(clearRes.body.cart.restaurant).toBeNull();
    expect(clearRes.body.cart.items).toEqual([]);
    expect(clearRes.body.cart.version).toBe(6);

    // Clearing already-empty cart does not bump version
    const clearEmptyAgain = await request(app)
      .delete('/api/cart')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(clearEmptyAgain.status).toBe(200);
    expect(clearEmptyAgain.body.cart.version).toBe(6);

    // Suppress unused variable warning if dish2 isn't needed here
    expect(dish2.id).toBeDefined();
  });

  it('enforces veg, allergen, unknown allergen, spice, budget, closed restaurant, and open-hours guardrails', async () => {
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });

    // Find a veg user with peanut allergy, max_spice_level=2, budget=30000 paise
    const user = await createTestUser({
      diet: 'veg',
      allergens: ['peanut'],
      max_spice_level: 2,
      default_budget_paise: 30000
    });

    // Find an open restaurant with nonveg, peanut, and high-spice dishes
    const openRest = await pool.query<{ id: string }>(
      `SELECT id FROM restaurants WHERE is_open = true AND open_hours = '10:00-23:00' LIMIT 1`
    );
    const openRestId = openRest.rows[0]!.id;

    const nonvegDish = await pool.query<{ id: string }>(
      `SELECT id FROM dishes WHERE restaurant_id = $1 AND veg_type = 'nonveg' LIMIT 1`,
      [openRestId]
    );
    if (nonvegDish.rows[0]) {
      const res = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dish_id: nonvegDish.rows[0].id, quantity: 1 });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('GUARDRAIL_VIOLATION');
    }

    const peanutDish = await pool.query<{ id: string }>(
      `SELECT id FROM dishes WHERE veg_type = 'veg' AND 'peanut' = ANY(allergens) AND restaurant_id IN (SELECT id FROM restaurants WHERE is_open = true) LIMIT 1`
    );
    if (peanutDish.rows[0]) {
      const res = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dish_id: peanutDish.rows[0].id, quantity: 1 });
      expect(res.status).toBe(422);
    }

    const spicyDish = await pool.query<{ id: string }>(
      `SELECT id FROM dishes WHERE veg_type = 'veg' AND spice_level >= 4 AND restaurant_id IN (SELECT id FROM restaurants WHERE is_open = true) LIMIT 1`
    );
    if (spicyDish.rows[0]) {
      const res = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dish_id: spicyDish.rows[0].id, quantity: 1 });
      expect(res.status).toBe(422);
    }

    // Closed restaurant
    const closedDish = await pool.query<{ id: string }>(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = false AND d.veg_type = 'veg' AND d.spice_level <= 2 AND d.price_paise <= 30000 AND d.allergens = '{}' LIMIT 1`
    );
    if (closedDish.rows[0]) {
      const res = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dish_id: closedDish.rows[0].id, quantity: 1 });
      expect(res.status).toBe(422);
    }

    // Outside opening hours (03:00 IST = 21:30 UTC previous day -> closed for both 10:00-23:00 and 18:00-02:00)
    const safeDish = await pool.query<{ id: string; price_paise: number }>(
      `SELECT d.id, d.price_paise FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = true AND d.veg_type = 'veg' AND d.jain_friendly = false AND d.spice_level <= 2 AND d.price_paise <= 20000 AND d.allergens = '{}' LIMIT 1`
    );
    expect(safeDish.rows[0]).toBeDefined();
    const validDish = safeDish.rows[0]!;

    await expect(
      addCartItem(
        pool,
        user.userId,
        { dish_id: validDish.id, quantity: 1 },
        new Date('2026-12-21T21:30:00Z') // 03:00 IST
      )
    ).rejects.toThrow(/outside its opening hours/i);

    // Unknown (NULL) allergen dish fails closed for allergic user
    await pool.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
       VALUES ('D9998', $1, 'Mystery Veg Dish', 'veg', true, 1, NULL, 10000, 10, 4.0)`,
      [openRestId]
    );
    try {
      const nullAllergenRes = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dish_id: 'D9998', quantity: 1 });
      expect(nullAllergenRes.status).toBe(422);
    } finally {
      await pool.query(`DELETE FROM dishes WHERE id = 'D9998'`);
    }

    // Add valid dish, then tighten profile and verify PATCH /api/cart/items/:itemId revalidates
    const openTime = new Date('2026-12-21T06:00:00Z'); // 11:30 IST
    const added = await addCartItem(
      pool,
      user.userId,
      { dish_id: validDish.id, quantity: 1 },
      openTime
    );
    expect(added.items).toHaveLength(1);
    const itemId = added.items[0]!.id;

    // Budget exceeded when raising quantity past 30000 paise
    const overBudgetQty = Math.floor(30000 / validDish.price_paise) + 1;
    if (overBudgetQty <= 20) {
      const budgetRes = await request(app)
        .patch(`/api/cart/items/${itemId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ quantity: overBudgetQty });
      expect(budgetRes.status).toBe(422);
    }

    // Tighten profile to jain; if validDish is not jain_friendly, PATCH quantity=1 fails
    await pool.query(`UPDATE user_profiles SET diet = 'jain' WHERE user_id = $1`, [user.userId]);
    const dishMeta = await pool.query<{ jain_friendly: boolean }>(
      `SELECT jain_friendly FROM dishes WHERE id = $1`,
      [validDish.id]
    );
    if (!dishMeta.rows[0]!.jain_friendly) {
      const revalRes = await request(app)
        .patch(`/api/cart/items/${itemId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ quantity: 1 });
      expect(revalRes.status).toBe(422);
    }
  });

  it('handles concurrent cart mutations without duplicate rows or lost quantities', async () => {
    const user = await createTestUser();
    const safeDish = await pool.query<{ id: string }>(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = true AND r.open_hours = '10:00-23:00' AND d.price_paise <= 20000 LIMIT 1`
    );
    const dishId = safeDish.rows[0]!.id;
    const openTime = new Date('2026-12-21T06:00:00Z'); // 11:30 IST

    await Promise.all([
      addCartItem(pool, user.userId, { dish_id: dishId, quantity: 2 }, openTime),
      addCartItem(pool, user.userId, { dish_id: dishId, quantity: 3 }, openTime)
    ]);

    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const cartRes = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${user.token}`);

    expect(cartRes.status).toBe(200);
    expect(cartRes.body.cart.items).toHaveLength(1);
    expect(cartRes.body.cart.items[0].quantity).toBe(5);
    expect(cartRes.body.cart.version).toBe(3);
  });

  it('returns a consistent cart snapshot during concurrent mutations', async () => {
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const user = await createTestUser();
    const restaurantId = 'R9901';
    const dishA = 'D9901';
    const dishB = 'D9902';
    const dishC = 'D9903';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishA, restaurantId, { pricePaise: 10000 });
    await createTestDish(dishB, restaurantId, { pricePaise: 20000 });
    await createTestDish(dishC, restaurantId, { pricePaise: 30000 });
    const openTime = new Date('2026-12-21T06:00:00Z');

    await addCartItem(pool, user.userId, { dish_id: dishA, quantity: 1 }, openTime);

    const getCart = () =>
      request(app).get('/api/cart').set('Authorization', `Bearer ${user.token}`);

    await Promise.all([
      addCartItem(pool, user.userId, { dish_id: dishB, quantity: 1 }, openTime),
      addCartItem(pool, user.userId, { dish_id: dishC, quantity: 2 }, openTime),
      getCart(),
      getCart()
    ]);

    const concurrentGets = await Promise.all([getCart(), getCart(), getCart()]);
    for (const res of concurrentGets) {
      expect(res.status).toBe(200);
      const cart = res.body.cart;
      const expectedSubtotal = cart.items.reduce(
        (sum: number, item: { line_total_paise: number }) => sum + item.line_total_paise,
        0
      );
      const expectedCount = cart.items.reduce(
        (sum: number, item: { quantity: number }) => sum + item.quantity,
        0
      );
      expect(cart.subtotal_paise).toBe(expectedSubtotal);
      expect(cart.item_count).toBe(expectedCount);
      if (cart.items.length === 0) {
        expect(cart.restaurant).toBeNull();
        expect(cart.subtotal_paise).toBe(0);
      } else {
        expect(cart.restaurant).not.toBeNull();
        expect(cart.restaurant.id).toBe(restaurantId);
      }
    }

    const finalCart = await getCart();
    expect(finalCart.status).toBe(200);
    expect(finalCart.body.cart.items).toHaveLength(3);
    expect(finalCart.body.cart.version).toBe(4);
    expect(finalCart.body.cart.item_count).toBe(4);
    expect(finalCart.body.cart.subtotal_paise).toBe(10000 + 20000 + 30000 * 2);
  });

  it('supports multiple dishes and enforces PATCH boundaries, merge cap, delete remainder, and clear', async () => {
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const user = await createTestUser();
    const restaurantId = 'R9904';
    const dishA = 'D9904';
    const dishB = 'D9905';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishA, restaurantId, { pricePaise: 10000 });
    await createTestDish(dishB, restaurantId, { pricePaise: 20000 });
    const auth = { Authorization: `Bearer ${user.token}` };

    const add1 = await request(app)
      .post('/api/cart/items')
      .set(auth)
      .send({ dish_id: dishA, quantity: 2 });
    expect(add1.status).toBe(200);
    expect(add1.body.cart.version).toBe(2);
    expect(add1.body.cart.items).toHaveLength(1);
    expect(add1.body.cart.subtotal_paise).toBe(20000);

    const add2 = await request(app)
      .post('/api/cart/items')
      .set(auth)
      .send({ dish_id: dishB, quantity: 1 });
    expect(add2.status).toBe(200);
    expect(add2.body.cart.version).toBe(3);
    expect(add2.body.cart.items).toHaveLength(2);
    expect(add2.body.cart.restaurant.id).toBe(restaurantId);
    expect(add2.body.cart.subtotal_paise).toBe(40000);
    expect(add2.body.cart.item_count).toBe(3);

    const itemA = add2.body.cart.items.find(
      (item: { dish_id: string }) => item.dish_id === dishA
    );
    const itemB = add2.body.cart.items.find(
      (item: { dish_id: string }) => item.dish_id === dishB
    );
    expect(itemA).toBeDefined();
    expect(itemB).toBeDefined();

    const patchOk = await request(app)
      .patch(`/api/cart/items/${itemA.id}`)
      .set(auth)
      .send({ quantity: 3 });
    expect(patchOk.status).toBe(200);
    expect(patchOk.body.cart.version).toBe(4);
    expect(patchOk.body.cart.subtotal_paise).toBe(50000);
    expect(patchOk.body.cart.item_count).toBe(4);

    for (const quantity of [0, 21, 1.5]) {
      const rejected = await request(app)
        .patch(`/api/cart/items/${itemA.id}`)
        .set(auth)
        .send({ quantity });
      expect(rejected.status).toBe(400);
    }

    const afterBoundaries = await request(app).get('/api/cart').set(auth);
    expect(afterBoundaries.status).toBe(200);
    expect(afterBoundaries.body.cart.version).toBe(4);
    expect(afterBoundaries.body.cart.subtotal_paise).toBe(50000);
    expect(afterBoundaries.body.cart.item_count).toBe(4);

    const mergeReject = await request(app)
      .post('/api/cart/items')
      .set(auth)
      .send({ dish_id: dishA, quantity: 18 });
    expect(mergeReject.status).toBe(400);
    expect(mergeReject.body.code).toBe('INVALID_QUANTITY');

    const afterMergeReject = await request(app).get('/api/cart').set(auth);
    expect(afterMergeReject.body.cart.version).toBe(4);
    expect(afterMergeReject.body.cart.items).toHaveLength(2);
    expect(afterMergeReject.body.cart.subtotal_paise).toBe(50000);

    const deleteB = await request(app)
      .delete(`/api/cart/items/${itemB.id}`)
      .set(auth);
    expect(deleteB.status).toBe(200);
    expect(deleteB.body.cart.version).toBe(5);
    expect(deleteB.body.cart.items).toHaveLength(1);
    expect(deleteB.body.cart.items[0].dish_id).toBe(dishA);
    expect(deleteB.body.cart.restaurant.id).toBe(restaurantId);
    expect(deleteB.body.cart.subtotal_paise).toBe(30000);

    const readdB = await request(app)
      .post('/api/cart/items')
      .set(auth)
      .send({ dish_id: dishB, quantity: 1 });
    expect(readdB.status).toBe(200);
    expect(readdB.body.cart.version).toBe(6);
    expect(readdB.body.cart.items).toHaveLength(2);

    const clear = await request(app).delete('/api/cart').set(auth);
    expect(clear.status).toBe(200);
    expect(clear.body.cart.version).toBe(7);
    expect(clear.body.cart.restaurant).toBeNull();
    expect(clear.body.cart.items).toEqual([]);
    expect(clear.body.cart.subtotal_paise).toBe(0);
    expect(clear.body.cart.item_count).toBe(0);
  });

  it('revalidates existing cart items when adding after profile restrictions tighten', async () => {
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const user = await createTestUser({ diet: 'nonveg', allergens: [], max_spice_level: 5 });
    const restaurantId = 'R9906';
    const nonJainDish = 'D9906';
    const jainDish = 'D9907';
    await createTestRestaurant(restaurantId);
    await createTestDish(nonJainDish, restaurantId, { vegType: 'veg', jainFriendly: false });
    await createTestDish(jainDish, restaurantId, { vegType: 'veg', jainFriendly: true });
    const auth = { Authorization: `Bearer ${user.token}` };

    const added = await request(app)
      .post('/api/cart/items')
      .set(auth)
      .send({ dish_id: nonJainDish, quantity: 1 });
    expect(added.status).toBe(200);
    expect(added.body.cart.version).toBe(2);

    await pool.query(`UPDATE user_profiles SET diet = 'jain' WHERE user_id = $1`, [user.userId]);

    const before = await request(app).get('/api/cart').set(auth);
    expect(before.body.cart.version).toBe(2);
    expect(before.body.cart.items).toHaveLength(1);
    expect(before.body.cart.subtotal_paise).toBe(10000);

    const rejected = await request(app)
      .post('/api/cart/items')
      .set(auth)
      .send({ dish_id: jainDish, quantity: 1 });
    expect(rejected.status).toBe(422);
    expect(rejected.body.code).toBe('GUARDRAIL_VIOLATION');
    expect(
      rejected.body.violations?.some(
        (violation: { code: string }) => violation.code === 'DIET_VIOLATION'
      )
    ).toBe(true);

    const after = await request(app).get('/api/cart').set(auth);
    expect(after.body.cart.version).toBe(2);
    expect(after.body.cart.items).toHaveLength(1);
    expect(after.body.cart.items[0].dish_id).toBe(nonJainDish);
    expect(after.body.cart.subtotal_paise).toBe(10000);
    expect(after.body.cart.item_count).toBe(1);
  });

  it('handles concurrent different-dish additions and rejects invalid identifiers', async () => {
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const user = await createTestUser();
    const restaurantId = 'R9908';
    const dishA = 'D9908';
    const dishB = 'D9909';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishA, restaurantId, { pricePaise: 10000 });
    await createTestDish(dishB, restaurantId, { pricePaise: 20000 });
    const openTime = new Date('2026-12-21T06:00:00Z');
    const auth = { Authorization: `Bearer ${user.token}` };

    await Promise.all([
      addCartItem(pool, user.userId, { dish_id: dishA, quantity: 1 }, openTime),
      addCartItem(pool, user.userId, { dish_id: dishB, quantity: 2 }, openTime)
    ]);

    const cartRes = await request(app).get('/api/cart').set(auth);
    expect(cartRes.status).toBe(200);
    expect(cartRes.body.cart.items).toHaveLength(2);
    expect(cartRes.body.cart.version).toBe(3);
    expect(cartRes.body.cart.restaurant.id).toBe(restaurantId);
    expect(cartRes.body.cart.item_count).toBe(3);
    expect(cartRes.body.cart.subtotal_paise).toBe(50000);

    const invalidDishFormat = await request(app)
      .post('/api/cart/items')
      .set(auth)
      .send({ dish_id: 'not-a-dish', quantity: 1 });
    expect(invalidDishFormat.status).toBe(400);
    expect(invalidDishFormat.body.code).toBe('VALIDATION_ERROR');

    const unknownDish = await request(app)
      .post('/api/cart/items')
      .set(auth)
      .send({ dish_id: 'D0000', quantity: 1 });
    expect(unknownDish.status).toBe(404);
    expect(unknownDish.body.code).toBe('DISH_NOT_FOUND');

    const invalidItemFormatPatch = await request(app)
      .patch('/api/cart/items/not-a-uuid')
      .set(auth)
      .send({ quantity: 1 });
    expect(invalidItemFormatPatch.status).toBe(400);

    const invalidItemFormatDelete = await request(app)
      .delete('/api/cart/items/not-a-uuid')
      .set(auth);
    expect(invalidItemFormatDelete.status).toBe(400);

    const missingItemId = '00000000-0000-4000-8000-000000000099';
    const missingPatch = await request(app)
      .patch(`/api/cart/items/${missingItemId}`)
      .set(auth)
      .send({ quantity: 1 });
    expect(missingPatch.status).toBe(404);
    expect(missingPatch.body.code).toBe('CART_ITEM_NOT_FOUND');

    const missingDelete = await request(app)
      .delete(`/api/cart/items/${missingItemId}`)
      .set(auth);
    expect(missingDelete.status).toBe(404);
    expect(missingDelete.body.code).toBe('CART_ITEM_NOT_FOUND');

    const after = await request(app).get('/api/cart').set(auth);
    expect(after.body.cart.version).toBe(3);
    expect(after.body.cart.items).toHaveLength(2);
    expect(after.body.cart.subtotal_paise).toBe(50000);
  });

  it('ignores client-supplied trusted fields on add and update', async () => {
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const userA = await createTestUser();
    const userB = await createTestUser();
    const restaurantId = 'R9911';
    const dishId = 'D9911';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 15000 });
    const authA = { Authorization: `Bearer ${userA.token}` };
    const authB = { Authorization: `Bearer ${userB.token}` };

    const maliciousAdd = await request(app)
      .post('/api/cart/items')
      .set(authA)
      .send({
        dish_id: dishId,
        quantity: 1,
        user_id: userB.userId,
        cart_id: '00000000-0000-4000-8000-000000000001',
        restaurant_id: 'R9999',
        price_paise: 1,
        unit_price_paise: 1,
        line_total_paise: 1,
        allergens: ['peanut'],
        spice_level: 5,
        diet: 'jain',
        max_spice_level: 0,
        default_budget_paise: 1,
        veg_type: 'nonveg',
        jain_friendly: false
      });
    expect(maliciousAdd.status).toBe(200);
    expect(maliciousAdd.body.cart.items).toHaveLength(1);
    expect(maliciousAdd.body.cart.items[0].unit_price_paise).toBe(15000);
    expect(maliciousAdd.body.cart.items[0].line_total_paise).toBe(15000);
    expect(maliciousAdd.body.cart.subtotal_paise).toBe(15000);
    expect(maliciousAdd.body.cart.restaurant.id).toBe(restaurantId);
    expect(maliciousAdd.body.cart.version).toBe(2);

    const itemId = maliciousAdd.body.cart.items[0].id as string;
    const maliciousPatch = await request(app)
      .patch(`/api/cart/items/${itemId}`)
      .set(authA)
      .send({
        quantity: 2,
        user_id: userB.userId,
        cart_id: '00000000-0000-4000-8000-000000000001',
        restaurant_id: 'R9999',
        dish_id: 'D0000',
        price_paise: 1,
        allergens: ['peanut'],
        spice_level: 5,
        diet: 'jain'
      });
    expect(maliciousPatch.status).toBe(200);
    expect(maliciousPatch.body.cart.version).toBe(3);
    expect(maliciousPatch.body.cart.items).toHaveLength(1);
    expect(maliciousPatch.body.cart.items[0].dish_id).toBe(dishId);
    expect(maliciousPatch.body.cart.items[0].quantity).toBe(2);
    expect(maliciousPatch.body.cart.items[0].unit_price_paise).toBe(15000);
    expect(maliciousPatch.body.cart.items[0].line_total_paise).toBe(30000);
    expect(maliciousPatch.body.cart.subtotal_paise).toBe(30000);

    const userBCart = await request(app).get('/api/cart').set(authB);
    expect(userBCart.status).toBe(200);
    expect(userBCart.body.cart.items).toEqual([]);
    expect(userBCart.body.cart.restaurant).toBeNull();
    expect(userBCart.body.cart.version).toBe(1);
  });

  it('allows cart totals above the high-value threshold without treating it as acknowledgement', async () => {
    const app = createApp(pool, { now: () => new Date('2026-12-21T06:00:00Z') });
    const user = await createTestUser({ default_budget_paise: null });
    const restaurantId = 'R9912';
    const dishId = 'D9912';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 150000 });
    const auth = { Authorization: `Bearer ${user.token}` };

    const added = await request(app).post('/api/cart/items').set(auth).send({ dish_id: dishId, quantity: 2 });
    expect(added.status).toBe(200);
    expect(added.body.cart.subtotal_paise).toBe(300000);

    const itemId = added.body.cart.items[0].id as string;
    const updated = await request(app).patch(`/api/cart/items/${itemId}`).set(auth).send({ quantity: 3 });
    expect(updated.status).toBe(200);
    expect(updated.body.cart.subtotal_paise).toBe(450000);
  });
});

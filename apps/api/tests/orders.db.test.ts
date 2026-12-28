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

describe.skipIf(!testDbUrl)('orders PostgreSQL integration', () => {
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

  function auth(token: string) {
    return { Authorization: `Bearer ${token}` };
  }

  async function createTestUser(opts: {
    diet?: 'veg' | 'eggetarian' | 'jain' | 'nonveg';
    allergens?: string[];
    max_spice_level?: number;
    default_budget_paise?: number | null;
  } = {}) {
    const app = createApp(pool, { now: () => APP_NOW });
    const res = await request(app).post('/api/auth/signup').send({
      email: `orders-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
      password: 'StrongPassword123!',
      full_name: 'Orders Test User',
      diet: opts.diet ?? 'nonveg',
      allergens: opts.allergens ?? [],
      max_spice_level: opts.max_spice_level ?? 5,
      default_budget_paise: opts.default_budget_paise ?? null
    });
    expect(res.status).toBe(201);
    const userId = res.body.user.id as string;
    createdUserIds.push(userId);
    await pool.query(`UPDATE user_profiles SET default_city = 'Bengaluru' WHERE user_id = $1`, [userId]);
    return { token: res.body.token as string, userId };
  }

  async function createTestRestaurant(id: string, opts: { isOpen?: boolean; openHours?: string } = {}) {
    await pool.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ($1, $2, 'Bengaluru', 'Test Cuisine', 'Deterministic orders test restaurant', 12.9716, 77.5946, 4.0, $3, $4, 2)`,
      [id, `Orders Test Restaurant ${id}`, opts.openHours ?? '10:00-23:00', opts.isOpen ?? true]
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
        `Orders Test Dish ${id}`,
        opts.vegType ?? 'veg',
        opts.jainFriendly ?? true,
        opts.spiceLevel ?? 1,
        allergens,
        opts.pricePaise ?? 10000
      ]
    );
    createdDishIds.push(id);
  }

  async function addToCart(app: ReturnType<typeof createApp>, token: string, dishId: string, quantity: number) {
    const res = await request(app).post('/api/cart/items').set(auth(token)).send({ dish_id: dishId, quantity });
    expect(res.status).toBe(200);
    return res.body.cart;
  }

  async function createPreview(app: ReturnType<typeof createApp>, token: string) {
    const res = await request(app).post('/api/checkout/preview').set(auth(token));
    expect(res.status).toBe(201);
    return res.body.preview;
  }

  async function approvePreview(app: ReturnType<typeof createApp>, token: string, previewId: string) {
    const res = await request(app)
      .post(`/api/checkout/previews/${previewId}/approve`)
      .set(auth(token));
    expect(res.status).toBe(201);
    return res.body.approval.id as string;
  }

  async function placeOrderReq(
    app: ReturnType<typeof createApp>,
    token: string,
    previewId: string,
    approvalId: string,
    extra: Record<string, unknown> = {}
  ) {
    return request(app)
      .post('/api/orders')
      .set(auth(token))
      .send({ preview_id: previewId, approval_id: approvalId, confirm: true, ...extra });
  }

  async function getCart(app: ReturnType<typeof createApp>, token: string) {
    const res = await request(app).get('/api/cart').set(auth(token));
    expect(res.status).toBe(200);
    return res.body.cart;
  }

  async function placeNewOrder(
    app: ReturnType<typeof createApp>,
    token: string,
    restaurantId: string,
    dishId: string,
    quantity = 1
  ) {
    await addToCart(app, token, dishId, quantity);
    const preview = await createPreview(app, token);
    const approvalId = await approvePreview(app, token, preview.id);
    const placed = await placeOrderReq(app, token, preview.id, approvalId);
    expect(placed.status).toBe(201);
    return placed.body.order;
  }

  it('places an order with immutable snapshots, integer-paise totals, retrieval, and cart clearing', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9701';
    const dishA = 'D9701';
    const dishB = 'D9702';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishA, restaurantId, { pricePaise: 10000 });
    await createTestDish(dishB, restaurantId, { pricePaise: 20000 });

    const cartAfterAdds = await addToCart(app, user.token, dishA, 2);
    await addToCart(app, user.token, dishB, 1);
    const preview = await createPreview(app, user.token);
    expect(preview.cart_version).toBe(cartAfterAdds.version + 1);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(placed.status).toBe(201);
    const order = placed.body.order;
    expect(order.preview_id).toBe(preview.id);
    expect(order.status).toBe('placed');
    expect(order.restaurant.id).toBe(restaurantId);
    expect(order.items).toHaveLength(2);
    expect(order.item_count).toBe(3);
    expect(order.subtotal_paise).toBe(40000);
    expect(order.delivery_fee_paise).toBe(4000);
    expect(order.tax_paise).toBe(2000);
    expect(order.other_charges_paise).toBe(0);
    expect(order.total_paise).toBe(46000);
    expect(order.total_inr).toBe(460);
    for (const value of [
      order.subtotal_paise,
      order.delivery_fee_paise,
      order.tax_paise,
      order.other_charges_paise,
      order.total_paise
    ]) {
      expect(Number.isInteger(value)).toBe(true);
    }
    const itemA = order.items.find((item: { dish_id: string }) => item.dish_id === dishA);
    const itemB = order.items.find((item: { dish_id: string }) => item.dish_id === dishB);
    expect(itemA.dish_name).toBe(`Orders Test Dish ${dishA}`);
    expect(itemA.quantity).toBe(2);
    expect(itemA.unit_price_paise).toBe(10000);
    expect(itemA.line_total_paise).toBe(20000);
    expect(itemB.unit_price_paise).toBe(20000);
    expect(itemB.line_total_paise).toBe(20000);

    const cartAfter = await getCart(app, user.token);
    expect(cartAfter.items).toEqual([]);
    expect(cartAfter.restaurant).toBeNull();
    expect(cartAfter.subtotal_paise).toBe(0);
    expect(cartAfter.version).toBe(preview.cart_version + 1);

    const list = await request(app).get('/api/orders').set(auth(user.token));
    expect(list.status).toBe(200);
    expect(list.body.orders).toHaveLength(1);
    expect(list.body.orders[0].id).toBe(order.id);

    const fetched = await request(app).get(`/api/orders/${order.id}`).set(auth(user.token));
    expect(fetched.status).toBe(200);
    expect(fetched.body.order.id).toBe(order.id);
    expect(fetched.body.order.items).toHaveLength(2);
  });

  it('prevent duplicate confirmation and handles concurrent confirmation safely', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9702';
    const dishId = 'D9703';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 10000 });

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const first = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(first.status).toBe(201);

    const second = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('PREVIEW_ALREADY_USED');

    const orders = await request(app).get('/api/orders').set(auth(user.token));
    expect(orders.body.orders).toHaveLength(1);

    const concurrentUser = await createTestUser();
    await addToCart(app, concurrentUser.token, dishId, 1);
    const concurrentPreview = await createPreview(app, concurrentUser.token);
    const concurrentApprovalId = await approvePreview(app, concurrentUser.token, concurrentPreview.id);
    const [r1, r2] = await Promise.all([
      placeOrderReq(app, concurrentUser.token, concurrentPreview.id, concurrentApprovalId),
      placeOrderReq(app, concurrentUser.token, concurrentPreview.id, concurrentApprovalId)
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    const concurrentOrders = await request(app).get('/api/orders').set(auth(concurrentUser.token));
    expect(concurrentOrders.body.orders).toHaveLength(1);
    const concurrentCart = await getCart(app, concurrentUser.token);
    expect(concurrentCart.items).toEqual([]);
  });

  it('rejects expired previews and previews owned by another user without using them', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const userA = await createTestUser();
    const userB = await createTestUser();
    const restaurantId = 'R9703';
    const dishId = 'D9704';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 10000 });

    await addToCart(app, userA.token, dishId, 1);
    const preview = await createPreview(app, userA.token);
    const cartBefore = await getCart(app, userA.token);
    const approvalId = await approvePreview(app, userA.token, preview.id);

    const expired = await placeOrderReq(app, userB.token, preview.id, approvalId);
    expect(expired.status).toBe(404);
    expect(expired.body.code).toBe('PREVIEW_NOT_FOUND');

    await pool.query('UPDATE checkout_previews SET expires_at = $2 WHERE id = $1', [
      preview.id,
      new Date(APP_NOW.getTime() + 5 * 60_000)
    ]);
    const expiredApp = createApp(pool, { now: () => new Date(APP_NOW.getTime() + 6 * 60_000) });
    const expiredPlace = await placeOrderReq(expiredApp, userA.token, preview.id, approvalId);
    expect(expiredPlace.status).toBe(409);
    expect(expiredPlace.body.code).toBe('PREVIEW_EXPIRED');

    const previewRow = await pool.query<{ used_at: Date | null }>(
      'SELECT used_at FROM checkout_previews WHERE id = $1',
      [preview.id]
    );
    expect(previewRow.rows[0]!.used_at).toBeNull();

    const cartAfter = await getCart(app, userA.token);
    expect(cartAfter.version).toBe(cartBefore.version);
    expect(cartAfter.items).toHaveLength(cartBefore.items.length);
    expect(cartAfter.subtotal_paise).toBe(cartBefore.subtotal_paise);
  });

  it('rejects stale previews when catalog price changes and preserves the cart', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9704';
    const dishId = 'D9705';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 10000 });

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    const cartBefore = await getCart(app, user.token);
    const approvalId = await approvePreview(app, user.token, preview.id);

    await pool.query('UPDATE dishes SET price_paise = price_paise + 100 WHERE id = $1', [dishId]);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(placed.status).toBe(409);
    expect(placed.body.code).toBe('PREVIEW_STALE');

    const cartAfter = await getCart(app, user.token);
    expect(cartAfter.version).toBe(cartBefore.version);
    expect(cartAfter.items).toHaveLength(1);
    expect(cartAfter.items[0].dish_id).toBe(cartBefore.items[0].dish_id);
    expect(cartAfter.items[0].quantity).toBe(cartBefore.items[0].quantity);

    const previewRow = await pool.query<{ used_at: Date | null }>(
      'SELECT used_at FROM checkout_previews WHERE id = $1',
      [preview.id]
    );
    expect(previewRow.rows[0]!.used_at).toBeNull();
  });

  it('revalidates profile restrictions and restaurant closure at placement time', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const profileUser = await createTestUser({ diet: 'nonveg', allergens: [], max_spice_level: 5 });
    const closedUser = await createTestUser();
    const restaurantId = 'R9705';
    const nonJainDish = 'D9706';
    const closedDish = 'D9707';
    await createTestRestaurant(restaurantId);
    await createTestDish(nonJainDish, restaurantId, { vegType: 'veg', jainFriendly: false });
    await createTestDish(closedDish, restaurantId, { vegType: 'veg', jainFriendly: true });

    await addToCart(app, profileUser.token, nonJainDish, 1);
    const profilePreview = await createPreview(app, profileUser.token);
    const profileApprovalId = await approvePreview(app, profileUser.token, profilePreview.id);
    await pool.query(`UPDATE user_profiles SET diet = 'jain' WHERE user_id = $1`, [profileUser.userId]);
    const profilePlace = await placeOrderReq(app, profileUser.token, profilePreview.id, profileApprovalId);
    expect(profilePlace.status).toBe(422);
    expect(profilePlace.body.code).toBe('GUARDRAIL_VIOLATION');

    await addToCart(app, closedUser.token, closedDish, 1);
    const closedPreview = await createPreview(app, closedUser.token);
    const closedApprovalId = await approvePreview(app, closedUser.token, closedPreview.id);
    await pool.query('UPDATE restaurants SET is_open = false WHERE id = $1', [restaurantId]);
    const closedPlace = await placeOrderReq(app, closedUser.token, closedPreview.id, closedApprovalId);
    expect(closedPlace.status).toBe(422);
    expect(closedPlace.body.code).toBe('GUARDRAIL_VIOLATION');

    const profileCart = await getCart(app, profileUser.token);
    expect(profileCart.items).toHaveLength(1);
    const closedCart = await getCart(app, closedUser.token);
    expect(closedCart.items).toHaveLength(1);
  });

  it('enforces order ownership for retrieval and cancellation', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const userA = await createTestUser();
    const userB = await createTestUser();
    const restaurantId = 'R9706';
    const dishId = 'D9708';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 10000 });

    const order = await placeNewOrder(app, userA.token, restaurantId, dishId, 1);

    const listB = await request(app).get('/api/orders').set(auth(userB.token));
    expect(listB.status).toBe(200);
    expect(listB.body.orders).toEqual([]);

    const getB = await request(app).get(`/api/orders/${order.id}`).set(auth(userB.token));
    expect(getB.status).toBe(404);
    expect(getB.body.code).toBe('ORDER_NOT_FOUND');

    const cancelB = await request(app).post(`/api/orders/${order.id}/cancel`).set(auth(userB.token));
    expect(cancelB.status).toBe(404);
    expect(cancelB.body.code).toBe('ORDER_NOT_FOUND');

    const getA = await request(app).get(`/api/orders/${order.id}`).set(auth(userA.token));
    expect(getA.status).toBe(200);
    expect(getA.body.order.status).toBe('placed');
  });

  it('cancels only placed orders safely and ignores client-supplied status', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9707';
    const dishId = 'D9709';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 10000 });

    const first = await placeNewOrder(app, user.token, restaurantId, dishId, 1);
    const cancel = await request(app)
      .post(`/api/orders/${first.id}/cancel`)
      .set(auth(user.token))
      .send({ status: 'delivered', cancelled_at: '2000-01-01T00:00:00.000Z' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    expect(cancel.body.order.cancelled_at).toBe(APP_NOW.toISOString());
    expect(cancel.body.order.items).toHaveLength(1);

    const doubleCancel = await request(app).post(`/api/orders/${first.id}/cancel`).set(auth(user.token));
    expect(doubleCancel.status).toBe(409);
    expect(doubleCancel.body.code).toBe('ORDER_NOT_CANCELLABLE');

    const second = await placeNewOrder(app, user.token, restaurantId, dishId, 1);
    await pool.query(`UPDATE orders SET status = 'delivered', cancelled_at = NULL WHERE id = $1`, [second.id]);
    const deliveredCancel = await request(app).post(`/api/orders/${second.id}/cancel`).set(auth(user.token));
    expect(deliveredCancel.status).toBe(409);
    expect(deliveredCancel.body.code).toBe('ORDER_NOT_CANCELLABLE');

    const third = await placeNewOrder(app, user.token, restaurantId, dishId, 1);
    const [c1, c2] = await Promise.all([
      request(app).post(`/api/orders/${third.id}/cancel`).set(auth(user.token)),
      request(app).post(`/api/orders/${third.id}/cancel`).set(auth(user.token))
    ]);
    const cancelStatuses = [c1.status, c2.status].sort((a, b) => a - b);
    expect(cancelStatuses).toEqual([200, 409]);

    const finalOrder = await request(app).get(`/api/orders/${third.id}`).set(auth(user.token));
    expect(finalOrder.body.order.status).toBe('cancelled');
  });

  it('ignores client-supplied trusted fields during order placement', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const userA = await createTestUser();
    const userB = await createTestUser();
    const restaurantId = 'R9708';
    const dishId = 'D9710';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 15000 });

    await addToCart(app, userA.token, dishId, 1);
    const preview = await createPreview(app, userA.token);
    const approvalId = await approvePreview(app, userA.token, preview.id);

    const placed = await placeOrderReq(app, userA.token, preview.id, approvalId, {
      user_id: userB.userId,
      preview_id: preview.id,
      restaurant_id: 'R9999',
      status: 'delivered',
      subtotal_paise: 1,
      delivery_fee_paise: 1,
      tax_paise: 1,
      total_paise: 1,
      price_paise: 1,
      unit_price_paise: 1
    });
    expect(placed.status).toBe(201);
    const order = placed.body.order;
    expect(order.status).toBe('placed');
    expect(order.preview_id).toBe(preview.id);
    expect(order.restaurant.id).toBe(restaurantId);
    expect(order.subtotal_paise).toBe(15000);
    expect(order.delivery_fee_paise).toBe(4000);
    expect(order.tax_paise).toBe(750);
    expect(order.other_charges_paise).toBe(0);
    expect(order.total_paise).toBe(19750);
    expect(order.items[0].unit_price_paise).toBe(15000);

    const userBOrders = await request(app).get('/api/orders').set(auth(userB.token));
    expect(userBOrders.body.orders).toEqual([]);
  });

  it('rejects order placement when no delivery address or supported profile city exists', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    await pool.query(`UPDATE user_profiles SET default_city = NULL WHERE user_id = $1`, [user.userId]);
    const restaurantId = 'R9709';
    const dishId = 'D9711';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 10000 });

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(placed.status).toBe(400);
    expect(placed.body.code).toBe('LOCATION_REQUIRED');

    const orders = await request(app).get('/api/orders').set(auth(user.token));
    expect(orders.body.orders).toEqual([]);
    const cart = await getCart(app, user.token);
    expect(cart.items).toHaveLength(1);
  });

  it('rejects order placement when only non-default addresses and no profile city exist', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    await pool.query(`UPDATE user_profiles SET default_city = NULL WHERE user_id = $1`, [user.userId]);
    const restaurantId = 'R9712';
    const dishId = 'D9714';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 10000 });

    const firstAddress = await request(app)
      .post('/api/addresses')
      .set(auth(user.token))
      .send({
        label: 'First',
        address_line: '7 Non Default Road',
        city: 'Mumbai',
        lat: 19.076,
        lng: 72.8777
      });
    expect(firstAddress.status).toBe(201);
    const secondAddress = await request(app)
      .post('/api/addresses')
      .set(auth(user.token))
      .send({
        label: 'Second',
        address_line: '8 Non Default Road',
        city: 'Pune',
        lat: 18.5204,
        lng: 73.8567,
        is_default: false
      });
    expect(secondAddress.status).toBe(201);

    const clearDefault = await request(app)
      .patch(`/api/addresses/${firstAddress.body.address.id}`)
      .set(auth(user.token))
      .send({ is_default: false });
    expect(clearDefault.status).toBe(200);

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(placed.status).toBe(400);
    expect(placed.body.code).toBe('LOCATION_REQUIRED');

    const orders = await request(app).get('/api/orders').set(auth(user.token));
    expect(orders.body.orders).toEqual([]);
    const cart = await getCart(app, user.token);
    expect(cart.items).toHaveLength(1);
  });

  it('rejects high-value order placement without explicit acknowledgement', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: null });
    const restaurantId = 'R9713';
    const dishId = 'D9715';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 150000 });

    await addToCart(app, user.token, dishId, 2);
    const preview = await createPreview(app, user.token);
    expect(preview.high_value_acknowledgement_required).toBe(true);
    expect(preview.total_paise).toBeGreaterThan(200000);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(placed.status).toBe(422);
    expect(placed.body.code).toBe('HIGH_VALUE_ACKNOWLEDGEMENT_REQUIRED');

    const orders = await request(app).get('/api/orders').set(auth(user.token));
    expect(orders.body.orders).toEqual([]);
    const cart = await getCart(app, user.token);
    expect(cart.items).toHaveLength(1);
  });

  it('places a high-value order only with explicit acknowledgement', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: null });
    const restaurantId = 'R9714';
    const dishId = 'D9716';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 150000 });

    await addToCart(app, user.token, dishId, 2);
    const preview = await createPreview(app, user.token);
    expect(preview.high_value_acknowledgement_required).toBe(true);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId, {
      high_value_acknowledged: true
    });
    expect(placed.status).toBe(201);
    expect(placed.body.order.total_paise).toBeGreaterThan(200000);

    const cart = await getCart(app, user.token);
    expect(cart.items).toEqual([]);
  });

  it('places an order at exactly ₹2,000 without high-value acknowledgement', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: null });
    const restaurantId = 'R9715';
    const dishId = 'D9717';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 186667 });

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    expect(preview.subtotal_paise).toBe(186667);
    expect(preview.total_paise).toBe(200000);
    expect(preview.high_value_acknowledgement_required).toBe(false);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(placed.status).toBe(201);
    expect(placed.body.order.total_paise).toBe(200000);
  });

  it('rejects order placement at ₹2,000.01 without high-value acknowledgement', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: null });
    const restaurantId = 'R9716';
    const dishId = 'D9718';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 186668 });

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    expect(preview.subtotal_paise).toBe(186668);
    expect(preview.total_paise).toBe(200001);
    expect(preview.high_value_acknowledgement_required).toBe(true);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId);
    expect(placed.status).toBe(422);
    expect(placed.body.code).toBe('HIGH_VALUE_ACKNOWLEDGEMENT_REQUIRED');

    const orders = await request(app).get('/api/orders').set(auth(user.token));
    expect(orders.body.orders).toEqual([]);
    const cart = await getCart(app, user.token);
    expect(cart.items).toHaveLength(1);
  });

  it('places an order at ₹2,000.01 with explicit high-value acknowledgement', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser({ default_budget_paise: null });
    const restaurantId = 'R9717';
    const dishId = 'D9719';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { pricePaise: 186668 });

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    expect(preview.subtotal_paise).toBe(186668);
    expect(preview.total_paise).toBe(200001);
    expect(preview.high_value_acknowledgement_required).toBe(true);
    const approvalId = await approvePreview(app, user.token, preview.id);

    const placed = await placeOrderReq(app, user.token, preview.id, approvalId, {
      high_value_acknowledged: true
    });
    expect(placed.status).toBe(201);
    expect(placed.body.order.total_paise).toBe(200001);

    const cart = await getCart(app, user.token);
    expect(cart.items).toEqual([]);
  });
});

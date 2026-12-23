import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { ORDER_PLACED_STATUS_MINUTES } from '../src/modules/orders/orderStatus.js';

const env = loadEnv();
const testDbUrl = env.TEST_DATABASE_URL ?? env.DATABASE_URL;
const APP_NOW = new Date('2026-10-06T12:00:00.000Z');
const PASSWORD = 'StrongPassword123!';

interface OrderStatusResponse {
  id: string;
  status: string;
  prep_minutes: number | null;
  travel_minutes: number | null;
  eta_minutes: number | null;
  created_at: string;
}

describe.skipIf(!testDbUrl)('Task 6 timestamp-derived order status', () => {
  let pool: Pool;
  let app: ReturnType<typeof createApp>;
  let currentNow: Date;
  const createdUserIds: string[] = [];
  const createdDishIds: string[] = [];
  const createdRestaurantIds: string[] = [];

  beforeAll(async () => {
    pool = createPool(testDbUrl!);
    await runMigrations(pool);
    currentNow = APP_NOW;
    app = createApp(pool, { now: () => currentNow });
  });

  beforeEach(() => {
    currentNow = APP_NOW;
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

  async function createTestUser() {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({
        email: `status-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
        password: PASSWORD,
        full_name: 'Order Status User',
        diet: 'nonveg',
        allergens: [],
        max_spice_level: 5,
        default_budget_paise: null
      });
    expect(res.status).toBe(201);
    const userId = res.body.user.id as string;
    createdUserIds.push(userId);
    return { userId, token: res.body.token as string };
  }

  async function createTestRestaurant(id: string, opts: { lat?: number; lng?: number } = {}) {
    await pool.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ($1, $2, 'Bengaluru', 'Test Cuisine', 'Deterministic status test restaurant', $3, $4, 4.0, '10:00-23:00', TRUE, 2)`,
      [id, `Status Test Restaurant ${id}`, opts.lat ?? 12.9716, opts.lng ?? 77.5946]
    );
    createdRestaurantIds.push(id);
  }

  async function createTestDish(
    id: string,
    restaurantId: string,
    opts: { prepMinutes?: number; pricePaise?: number } = {}
  ) {
    await pool.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
       VALUES ($1, $2, $3, 'veg', TRUE, 1, '{}', $4, $5, 4.0)`,
      [id, restaurantId, `Status Test Dish ${id}`, opts.pricePaise ?? 15000, opts.prepMinutes ?? 10]
    );
    createdDishIds.push(id);
  }

  async function createTestAddress(userId: string, lat: number, lng: number) {
    await pool.query(
      `INSERT INTO user_addresses (user_id, label, address_line, city, lat, lng, is_default)
       VALUES ($1, 'Home', '1 Test Street', 'Bengaluru', $2, $3, TRUE)`,
      [userId, lat, lng]
    );
  }

  async function addItemToCart(token: string, dishId: string, quantity = 1) {
    const res = await request(app)
      .post('/api/cart/items')
      .set(auth(token))
      .send({ dish_id: dishId, quantity });
    expect(res.status).toBe(200);
  }

  async function createPreview(token: string): Promise<string> {
    const res = await request(app).post('/api/checkout/preview').set(auth(token));
    expect(res.status).toBe(201);
    return res.body.preview.id as string;
  }

  async function placeNewOrder(token: string): Promise<OrderStatusResponse> {
    const previewId = await createPreview(token);
    const approvalRes = await request(app)
      .post(`/api/checkout/previews/${previewId}/approve`)
      .set(auth(token));
    expect(approvalRes.status).toBe(201);
    const res = await request(app)
      .post('/api/orders')
      .set(auth(token))
      .send({ preview_id: previewId, approval_id: approvalRes.body.approval.id, confirm: true });
    expect(res.status).toBe(201);
    return res.body.order as OrderStatusResponse;
  }

  async function getOrder(token: string, orderId: string): Promise<OrderStatusResponse> {
    const res = await request(app).get(`/api/orders/${orderId}`).set(auth(token));
    expect(res.status).toBe(200);
    return res.body.order as OrderStatusResponse;
  }

  function setNow(minutesAfterPlacement: number) {
    currentNow = new Date(APP_NOW.getTime() + minutesAfterPlacement * 60_000);
  }

  async function setupOrderableUser(restaurantId: string, dishId: string) {
    const user = await createTestUser();
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId, { prepMinutes: 10 });
    await createTestAddress(user.userId, 13.0216, 77.5946);
    await addItemToCart(user.token, dishId);
    return user;
  }

  it('returns PLACED for a newly placed order', async () => {
    const user = await setupOrderableUser('R9811', 'D9811');
    const order = await placeNewOrder(user.token);
    expect(order.status).toBe('placed');
    expect(order.prep_minutes).toBe(10);
    expect(order.travel_minutes).toBeGreaterThan(0);
    expect(order.eta_minutes).toBe((order.prep_minutes ?? 0) + (order.travel_minutes ?? 0));
    expect((await getOrder(user.token, order.id)).status).toBe('placed');
  });

  it('becomes PREPARING at the configured threshold', async () => {
    const user = await setupOrderableUser('R9812', 'D9812');
    const order = await placeNewOrder(user.token);
    setNow(ORDER_PLACED_STATUS_MINUTES - 1);
    expect((await getOrder(user.token, order.id)).status).toBe('placed');
    setNow(ORDER_PLACED_STATUS_MINUTES);
    expect((await getOrder(user.token, order.id)).status).toBe('preparing');
  });

  it('becomes OUT_FOR_DELIVERY at the configured threshold', async () => {
    const user = await setupOrderableUser('R9813', 'D9813');
    const order = await placeNewOrder(user.token);
    const preparingEnd = ORDER_PLACED_STATUS_MINUTES + (order.prep_minutes ?? 0);
    setNow(preparingEnd - 1);
    expect((await getOrder(user.token, order.id)).status).toBe('preparing');
    setNow(preparingEnd);
    expect((await getOrder(user.token, order.id)).status).toBe('out_for_delivery');
  });

  it('becomes DELIVERED at the configured threshold', async () => {
    const user = await setupOrderableUser('R9814', 'D9814');
    const order = await placeNewOrder(user.token);
    const deliveredAt = ORDER_PLACED_STATUS_MINUTES + (order.eta_minutes ?? 0);
    setNow(deliveredAt - 1);
    expect((await getOrder(user.token, order.id)).status).toBe('out_for_delivery');
    setNow(deliveredAt);
    expect((await getOrder(user.token, order.id)).status).toBe('delivered');
  });

  it('keeps cancelled orders terminal and never progressing', async () => {
    const user = await setupOrderableUser('R9815', 'D9815');
    const order = await placeNewOrder(user.token);
    const cancelRes = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(user.token));
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.order.status).toBe('cancelled');
    setNow(ORDER_PLACED_STATUS_MINUTES + (order.eta_minutes ?? 0) + 60);
    expect((await getOrder(user.token, order.id)).status).toBe('cancelled');
  });

  it('derives the same status after a simulated server restart', async () => {
    const user = await setupOrderableUser('R9816', 'D9816');
    const order = await placeNewOrder(user.token);
    const laterNow = new Date(
      APP_NOW.getTime() + (ORDER_PLACED_STATUS_MINUTES + (order.prep_minutes ?? 0) + 1) * 60_000
    );
    const restartedApp = createApp(pool, { now: () => laterNow });
    const res = await request(restartedApp).get(`/api/orders/${order.id}`).set(auth(user.token));
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('out_for_delivery');
    currentNow = laterNow;
    expect((await getOrder(user.token, order.id)).status).toBe(res.body.order.status);
  });

  it('returns deterministic statuses for repeated GET requests', async () => {
    const user = await setupOrderableUser('R9817', 'D9817');
    const order = await placeNewOrder(user.token);
    setNow(ORDER_PLACED_STATUS_MINUTES + (order.prep_minutes ?? 0) + 1);
    const first = await getOrder(user.token, order.id);
    const second = await getOrder(user.token, order.id);
    const listRes = await request(app).get('/api/orders').set(auth(user.token));
    expect(listRes.status).toBe(200);
    const listed = (listRes.body.orders as OrderStatusResponse[]).find((o) => o.id === order.id);
    expect(first.status).toBe('out_for_delivery');
    expect(second.status).toBe(first.status);
    expect(listed?.status).toBe(first.status);
  });

  it('progresses different orders independently', async () => {
    const user = await setupOrderableUser('R9818', 'D9818');
    const firstOrder = await placeNewOrder(user.token);
    setNow(15);
    await addItemToCart(user.token, 'D9818');
    const secondOrder = await placeNewOrder(user.token);
    setNow(20);
    expect((await getOrder(user.token, firstOrder.id)).status).toBe('out_for_delivery');
    expect((await getOrder(user.token, secondOrder.id)).status).toBe('preparing');
  });

  it('fails safely for missing timing snapshots and future timestamps', async () => {
    const user = await setupOrderableUser('R9819', 'D9819');
    const order = await placeNewOrder(user.token);
    await pool.query('UPDATE orders SET created_at = $2 WHERE id = $1', [
      order.id,
      new Date(APP_NOW.getTime() + 24 * 60 * 60_000)
    ]);
    currentNow = APP_NOW;
    expect((await getOrder(user.token, order.id)).status).toBe('placed');
    await pool.query(
      'UPDATE orders SET created_at = $2, prep_minutes = NULL, travel_minutes = NULL, eta_minutes = NULL WHERE id = $1',
      [order.id, APP_NOW]
    );
    setNow(1000);
    expect((await getOrder(user.token, order.id)).status).toBe('placed');
  });

  it('does not change historical timing when restaurant coordinates or dish prep change', async () => {
    const user = await setupOrderableUser('R9820', 'D9820');
    const order = await placeNewOrder(user.token);
    const before = await getOrder(user.token, order.id);
    setNow(ORDER_PLACED_STATUS_MINUTES + (before.prep_minutes ?? 0) + 1);
    const statusBeforeCatalogChange = (await getOrder(user.token, order.id)).status;
    await pool.query('UPDATE restaurants SET lat = $2, lng = $3 WHERE id = $1', [
      'R9820',
      12.9,
      77.5
    ]);
    await pool.query('UPDATE dishes SET prep_minutes = $2 WHERE id = $1', ['D9820', 30]);
    const after = await getOrder(user.token, order.id);
    expect(after.prep_minutes).toBe(before.prep_minutes);
    expect(after.travel_minutes).toBe(before.travel_minutes);
    expect(after.eta_minutes).toBe(before.eta_minutes);
    expect(after.status).toBe(statusBeforeCatalogChange);
  });
});

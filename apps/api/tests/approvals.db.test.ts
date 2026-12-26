import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';

const env = loadEnv();
const testDbUrl = env.TEST_DATABASE_URL ?? env.DATABASE_URL;
const APP_NOW = new Date('2026-12-22T06:00:00Z');
const MISSING_APPROVAL_ID = '00000000-0000-4000-8000-0000000000dd';

describe.skipIf(!testDbUrl)('order approvals PostgreSQL integration', () => {
  let pool: Pool;
  const createdUserIds: string[] = [];
  const createdDishIds: string[] = [];
  const createdRestaurantIds: string[] = [];

  beforeAll(async () => {
    pool = createPool(testDbUrl!);
    await runMigrations(pool);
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
    const app = createApp(pool, { now: () => APP_NOW });
    const res = await request(app).post('/api/auth/signup').send({
      email: `approvals-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
      password: 'StrongPassword123!',
      full_name: 'Approvals Test User',
      diet: 'nonveg',
      allergens: [],
      max_spice_level: 5,
      default_budget_paise: null
    });
    expect(res.status).toBe(201);
    const userId = res.body.user.id as string;
    createdUserIds.push(userId);
    await pool.query(`UPDATE user_profiles SET default_city = 'Bengaluru' WHERE user_id = $1`, [userId]);
    return { token: res.body.token as string, userId };
  }

  async function createTestRestaurant(id: string) {
    await pool.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ($1, $2, 'Bengaluru', 'Test Cuisine', 'Deterministic approvals test restaurant', 12.9716, 77.5946, 4.0, '10:00-23:00', TRUE, 2)`,
      [id, `Approvals Test Restaurant ${id}`]
    );
    createdRestaurantIds.push(id);
  }

  async function createTestDish(id: string, restaurantId: string, pricePaise = 10000) {
    await pool.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating)
       VALUES ($1, $2, $3, 'veg', TRUE, 1, '{}', $4, 10, 4.0)`,
      [id, restaurantId, `Approvals Test Dish ${id}`, pricePaise]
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
    return res.body.preview as { id: string; cart_version: number; expires_at: string };
  }

  async function approvePreview(app: ReturnType<typeof createApp>, token: string, previewId: string) {
    const res = await request(app)
      .post(`/api/checkout/previews/${previewId}/approve`)
      .set(auth(token));
    expect(res.status).toBe(201);
    return res.body.approval as { id: string; preview_id: string; expires_at: string };
  }

  async function placeOrderReq(
    app: ReturnType<typeof createApp>,
    token: string,
    previewId: string,
    approvalId: string
  ) {
    return request(app)
      .post('/api/orders')
      .set(auth(token))
      .send({ preview_id: previewId, approval_id: approvalId, confirm: true });
  }

  async function countApprovals(previewId: string) {
    const res = await pool.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM order_approvals WHERE preview_id = $1',
      [previewId]
    );
    return res.rows[0]!.count;
  }

  async function getApproval(approvalId: string) {
    const res = await pool.query<{ used_at: Date | null; expires_at: Date }>(
      'SELECT used_at, expires_at FROM order_approvals WHERE id = $1',
      [approvalId]
    );
    return res.rows[0]!;
  }

  it('creates an opaque single-use approval and places the order exactly once', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9801';
    const dishId = 'D9801';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId);

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    const approval = await approvePreview(app, user.token, preview.id);

    expect(Object.keys(approval).sort()).toEqual(['expires_at', 'id', 'preview_id']);
    expect(approval.preview_id).toBe(preview.id);
    expect(new Date(approval.expires_at).getTime()).toBe(APP_NOW.getTime() + 5 * 60_000);
    expect(await countApprovals(preview.id)).toBe(1);

    const placed = await placeOrderReq(app, user.token, preview.id, approval.id);
    expect(placed.status).toBe(201);
    expect(placed.body.order.preview_id).toBe(preview.id);

    const approvalRow = await getApproval(approval.id);
    expect(approvalRow.used_at).not.toBeNull();

    const reused = await placeOrderReq(app, user.token, preview.id, approval.id);
    expect(reused.status).toBe(409);

    const orders = await request(app).get('/api/orders').set(auth(user.token));
    expect(orders.body.orders).toHaveLength(1);
  });

  it('returns the same approval for concurrent approval attempts', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9802';
    const dishId = 'D9802';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId);

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);

    const [a1, a2] = await Promise.all([
      request(app).post(`/api/checkout/previews/${preview.id}/approve`).set(auth(user.token)),
      request(app).post(`/api/checkout/previews/${preview.id}/approve`).set(auth(user.token))
    ]);
    expect(a1.status).toBe(201);
    expect(a2.status).toBe(201);
    expect(a1.body.approval.id).toBe(a2.body.approval.id);
    expect(await countApprovals(preview.id)).toBe(1);

    const placed = await placeOrderReq(app, user.token, preview.id, a1.body.approval.id);
    expect(placed.status).toBe(201);
  });

  it('requires authentication, valid preview id, and an existing preview', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();

    const unauthenticated = await request(app).post(
      '/api/checkout/previews/223e4567-e89b-42d3-a456-426614174000/approve'
    );
    expect(unauthenticated.status).toBe(401);

    const invalidId = await request(app)
      .post('/api/checkout/previews/not-a-uuid/approve')
      .set(auth(user.token));
    expect(invalidId.status).toBe(400);
    expect(invalidId.body.code).toBe('VALIDATION_ERROR');

    const missing = await request(app)
      .post('/api/checkout/previews/223e4567-e89b-42d3-a456-426614174000/approve')
      .set(auth(user.token));
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('PREVIEW_NOT_FOUND');
  });

  it('rejects eval tokens for approval creation without creating approval records', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const evalRes = await request(app).post('/api/eval/token').send({});
    expect(evalRes.status).toBe(201);
    expect(evalRes.body.token_kind).toBe('eval');
    const evalToken = evalRes.body.token as string;
    createdUserIds.push(evalRes.body.user.id as string);

    const restaurantId = 'R9807';
    const dishId = 'D9807';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId);

    await addToCart(app, evalToken, dishId, 1);
    const evalPreview = await createPreview(app, evalToken);

    const evalApprove = await request(app)
      .post(`/api/checkout/previews/${evalPreview.id}/approve`)
      .set(auth(evalToken));
    expect(evalApprove.status).toBe(403);
    expect(evalApprove.body.code).toBe('SESSION_REQUIRED');
    expect(await countApprovals(evalPreview.id)).toBe(0);

    const sessionUser = await createTestUser();
    await addToCart(app, sessionUser.token, dishId, 1);
    const sessionPreview = await createPreview(app, sessionUser.token);
    const sessionApproval = await approvePreview(app, sessionUser.token, sessionPreview.id);
    expect(sessionApproval.preview_id).toBe(sessionPreview.id);
    expect(await countApprovals(sessionPreview.id)).toBe(1);
  });

  it('rejects cross-user approval and approval for a different preview', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const userA = await createTestUser();
    const userB = await createTestUser();
    const restaurantId = 'R9803';
    const dishId = 'D9803';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId);

    await addToCart(app, userA.token, dishId, 1);
    const previewA = await createPreview(app, userA.token);
    const approvalA = await approvePreview(app, userA.token, previewA.id);

    const crossUserApprove = await request(app)
      .post(`/api/checkout/previews/${previewA.id}/approve`)
      .set(auth(userB.token));
    expect(crossUserApprove.status).toBe(404);
    expect(crossUserApprove.body.code).toBe('PREVIEW_NOT_FOUND');

    const previewA2 = await createPreview(app, userA.token);
    const approvalA2 = await approvePreview(app, userA.token, previewA2.id);

    const mismatched = await placeOrderReq(app, userA.token, previewA2.id, approvalA.id);
    expect(mismatched.status).toBe(409);
    expect(mismatched.body.code).toBe('APPROVAL_MISMATCH');

    const orders = await request(app).get('/api/orders').set(auth(userA.token));
    expect(orders.body.orders).toEqual([]);

    const placed = await placeOrderReq(app, userA.token, previewA2.id, approvalA2.id);
    expect(placed.status).toBe(201);
  });

  it('rejects approval when the cart changes after preview', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9804';
    const dishId = 'D9804';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId);

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    const approval = await approvePreview(app, user.token, preview.id);

    await addToCart(app, user.token, dishId, 2);

    const staleApprove = await request(app)
      .post(`/api/checkout/previews/${preview.id}/approve`)
      .set(auth(user.token));
    expect(staleApprove.status).toBe(409);
    expect(staleApprove.body.code).toBe('PREVIEW_STALE');

    const stalePlace = await placeOrderReq(app, user.token, preview.id, approval.id);
    expect(stalePlace.status).toBe(409);
    expect(stalePlace.body.code).toBe('PREVIEW_STALE');

    const approvalRow = await getApproval(approval.id);
    expect(approvalRow.used_at).toBeNull();
  });

  it('rejects expired previews and expired approvals safely', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9805';
    const dishId = 'D9805';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId);

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);
    const approval = await approvePreview(app, user.token, preview.id);

    const expiredPreviewApp = createApp(pool, { now: () => new Date(APP_NOW.getTime() + 11 * 60_000) });
    const expiredPreviewApprove = await request(expiredPreviewApp)
      .post(`/api/checkout/previews/${preview.id}/approve`)
      .set(auth(user.token));
    expect(expiredPreviewApprove.status).toBe(409);
    expect(expiredPreviewApprove.body.code).toBe('PREVIEW_EXPIRED');

    const expiredApprovalApp = createApp(pool, { now: () => new Date(APP_NOW.getTime() + 6 * 60_000) });
    const expiredApprovalPlace = await placeOrderReq(expiredApprovalApp, user.token, preview.id, approval.id);
    expect(expiredApprovalPlace.status).toBe(409);
    expect(expiredApprovalPlace.body.code).toBe('APPROVAL_EXPIRED');

    const approvalRow = await getApproval(approval.id);
    expect(approvalRow.used_at).toBeNull();

    const orders = await request(app).get('/api/orders').set(auth(user.token));
    expect(orders.body.orders).toEqual([]);
  });

  it('requires approval_id when placing an order', async () => {
    const app = createApp(pool, { now: () => APP_NOW });
    const user = await createTestUser();
    const restaurantId = 'R9806';
    const dishId = 'D9806';
    await createTestRestaurant(restaurantId);
    await createTestDish(dishId, restaurantId);

    await addToCart(app, user.token, dishId, 1);
    const preview = await createPreview(app, user.token);

    const missing = await request(app)
      .post('/api/orders')
      .set(auth(user.token))
      .send({ preview_id: preview.id, confirm: true });
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('VALIDATION_ERROR');

    const invalid = await request(app)
      .post('/api/orders')
      .set(auth(user.token))
      .send({ preview_id: preview.id, approval_id: 'bad', confirm: true });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('VALIDATION_ERROR');

    const notFound = await placeOrderReq(app, user.token, preview.id, MISSING_APPROVAL_ID);
    expect(notFound.status).toBe(404);
    expect(notFound.body.code).toBe('APPROVAL_NOT_FOUND');
  });
});

import type { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

describe('cart HTTP validation & auth guard (unit)', () => {
  const emptyPool = {
    query: async () => ({ rows: [] })
  } as unknown as Pool;

  it('rejects unauthenticated requests to all /api/cart endpoints', async () => {
    const app = createApp(emptyPool);

    expect((await request(app).get('/api/cart')).status).toBe(401);
    expect((await request(app).post('/api/cart/items').send({ dish_id: 'D0001', quantity: 1 })).status).toBe(401);
    expect((await request(app).patch('/api/cart/items/00000000-0000-4000-8000-000000000001').send({ quantity: 2 })).status).toBe(401);
    expect((await request(app).delete('/api/cart/items/00000000-0000-4000-8000-000000000001')).status).toBe(401);
    expect((await request(app).delete('/api/cart')).status).toBe(401);
  });
});

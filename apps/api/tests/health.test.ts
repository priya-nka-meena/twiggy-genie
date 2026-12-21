import type { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

describe('GET /health', () => {
  it('returns 200 when PostgreSQL responds', async () => {
    const healthyPool = {
      query: async () => ({ rows: [{ '?column?': 1 }] })
    } as unknown as Pool;

    const app = createApp(healthyPool);
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok' });
  });

  it('returns 503 when PostgreSQL is unreachable', async () => {
    const downPool = {
      query: async () => {
        throw new Error('connection refused');
      }
    } as unknown as Pool;

    const app = createApp(downPool);
    const res = await request(app).get('/health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'error', db: 'unreachable' });
  });
});

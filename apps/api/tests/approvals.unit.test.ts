import { describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';

function emptyPool(): Pool {
  return {
    query: async () => ({ rows: [], rowCount: 0 })
  } as unknown as Pool;
}

function evalTokenPool(): Pool {
  return {
    query: async () => ({
      rows: [
        {
          token_id: 'token-1',
          user_id: 'user-1',
          token_kind: 'eval',
          expires_at: new Date(Date.now() + 60_000),
          revoked_at: null
        }
      ],
      rowCount: 1
    })
  } as unknown as Pool;
}

describe('order approval auth guards', () => {
  it('requires authentication for approval and order placement', async () => {
    const app = createApp(emptyPool());

    const approve = await request(app).post(
      '/api/checkout/previews/223e4567-e89b-42d3-a456-426614174000/approve'
    );
    expect(approve.status).toBe(401);

    const place = await request(app).post('/api/orders').send({
      preview_id: '223e4567-e89b-42d3-a456-426614174000',
      approval_id: '523e4567-e89b-42d3-a456-426614174000',
      confirm: true
    });
    expect(place.status).toBe(401);
  });

  it('rejects eval tokens before approval creation', async () => {
    const app = createApp(evalTokenPool());

    const approve = await request(app)
      .post('/api/checkout/previews/223e4567-e89b-42d3-a456-426614174000/approve')
      .set('Authorization', 'Bearer eval-token');

    expect(approve.status).toBe(403);
    expect(approve.body.code).toBe('SESSION_REQUIRED');
  });
});

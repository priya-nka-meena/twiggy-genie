import type { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { appendConversationMessages } from '../src/modules/conversations/conversations.service.js';

function userContent(text: string) {
  return { role: 'user', parts: [{ text }] };
}

describe('conversations HTTP auth guard (unit)', () => {
  const emptyPool = {
    query: async () => ({ rows: [] })
  } as unknown as Pool;

  it('rejects unauthenticated requests to all /api/conversations endpoints', async () => {
    const app = createApp(emptyPool);
    const conversationId = '00000000-0000-4000-8000-000000000001';

    expect((await request(app).post('/api/conversations').send({})).status).toBe(401);
    expect((await request(app).get('/api/conversations')).status).toBe(401);
    expect((await request(app).get(`/api/conversations/${conversationId}`)).status).toBe(401);
    expect(
      (await request(app).post(`/api/conversations/${conversationId}/messages`).send({ messages: [userContent('hi')] }))
        .status
    ).toBe(401);
  });
});

describe('appendConversationMessages transaction rollback (unit)', () => {
  it('rolls back inserted messages when a later insert fails', async () => {
    const queries: string[] = [];
    let insertCount = 0;
    let committed = false;
    let rolledBack = false;
    let released = false;

    const client = {
      async query(sql: string, params?: unknown[]) {
        queries.push(sql);
        if (sql === 'BEGIN') {
          return { rows: [] };
        }
        if (sql === 'COMMIT') {
          committed = true;
          return { rows: [] };
        }
        if (sql === 'ROLLBACK') {
          rolledBack = true;
          return { rows: [] };
        }
        if (sql.includes('FROM conversations') && sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: 'conv-1',
                user_id: 'user-1',
                title: null,
                version: 1,
                last_message_at: null,
                created_at: new Date('2026-01-01T00:00:00Z'),
                updated_at: new Date('2026-01-01T00:00:00Z')
              }
            ]
          };
        }
        if (sql.includes('MAX(seq)')) {
          return { rows: [{ next_seq: 1 }] };
        }
        if (sql.includes('INSERT INTO conversation_messages')) {
          insertCount += 1;
          if (insertCount === 2) {
            throw new Error('forced insert failure');
          }
          const payload = typeof params?.[2] === 'string' ? JSON.parse(params[2]) : null;
          return {
            rows: [
              {
                id: `msg-${insertCount}`,
                conversation_id: 'conv-1',
                seq: insertCount,
                payload,
                created_at: new Date('2026-01-01T00:00:00Z')
              }
            ]
          };
        }
        if (sql.includes('UPDATE conversations')) {
          return {
            rows: [
              {
                id: 'conv-1',
                user_id: 'user-1',
                title: null,
                version: 2,
                last_message_at: new Date('2026-01-01T00:00:00Z'),
                created_at: new Date('2026-01-01T00:00:00Z'),
                updated_at: new Date('2026-01-01T00:00:00Z')
              }
            ]
          };
        }
        return { rows: [] };
      },
      release() {
        released = true;
      }
    };

    const pool = {
      connect: async () => client
    } as unknown as Pool;

    await expect(
      appendConversationMessages(pool, 'user-1', 'conv-1', [
        userContent('first'),
        { role: 'model', parts: [{ function_call: { name: 'view_cart', args: {} } }] }
      ])
    ).rejects.toThrow('forced insert failure');

    expect(insertCount).toBe(2);
    expect(rolledBack).toBe(true);
    expect(committed).toBe(false);
    expect(released).toBe(true);
    expect(queries).toContain('ROLLBACK');
    expect(queries).not.toContain('COMMIT');
  });
});

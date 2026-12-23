import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import {
  MAX_MESSAGE_PAYLOAD_BYTES,
  MAX_MESSAGES_PER_BATCH
} from '../src/modules/conversations/conversations.types.js';

const env = loadEnv();
const testDbUrl = env.TEST_DATABASE_URL ?? env.DATABASE_URL;

function userContent(text: string) {
  return { role: 'user', parts: [{ text }] };
}

function modelFunctionCall(name: string, args: Record<string, unknown> = {}) {
  return { role: 'model', parts: [{ function_call: { name, args } }] };
}

function userFunctionResponse(name: string, response: unknown) {
  return { role: 'user', parts: [{ function_response: { name, response } }] };
}

describe.skipIf(!testDbUrl)('conversation persistence PostgreSQL integration', () => {
  let pool: Pool;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    pool = createPool(testDbUrl!);
    await runMigrations(pool);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await pool.end();
  });

  async function createUser() {
    const app = createApp(pool);
    const res = await request(app).post('/api/auth/signup').send({
      email: `conv-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
      password: 'StrongPassword123!',
      full_name: 'Conversation Test User'
    });
    expect(res.status).toBe(201);
    const userId = res.body.user.id as string;
    createdUserIds.push(userId);
    return { token: res.body.token as string, userId };
  }

  function auth(token: string) {
    return { Authorization: `Bearer ${token}` };
  }

  async function createConversation(token: string, title?: string) {
    const app = createApp(pool);
    const res = await request(app)
      .post('/api/conversations')
      .set(auth(token))
      .send(title === undefined ? {} : { title });
    expect(res.status).toBe(201);
    return res.body.conversation as { id: string; version: number; last_message_at: string | null };
  }

  it('creates a conversation and lists only the authenticated user conversations', async () => {
    const app = createApp(pool);
    const userA = await createUser();
    const userB = await createUser();

    const convA = await createConversation(userA.token, 'Dinner planning');
    const convB = await createConversation(userB.token, 'Lunch planning');

    expect(convA.version).toBe(1);
    expect(convA.last_message_at).toBeNull();

    const listA = await request(app).get('/api/conversations').set(auth(userA.token));
    expect(listA.status).toBe(200);
    expect(listA.body.count).toBe(1);
    expect(listA.body.conversations).toHaveLength(1);
    expect(listA.body.conversations[0].id).toBe(convA.id);

    const listB = await request(app).get('/api/conversations').set(auth(userB.token));
    expect(listB.status).toBe(200);
    expect(listB.body.count).toBe(1);
    expect(listB.body.conversations[0].id).toBe(convB.id);
    expect(listA.body.conversations.map((c: { id: string }) => c.id)).not.toContain(convB.id);
  });

  it('retrieves ordered messages and appends multiple messages atomically', async () => {
    const app = createApp(pool);
    const user = await createUser();
    const conversation = await createConversation(user.token);

    const appendRes = await request(app)
      .post(`/api/conversations/${conversation.id}/messages`)
      .set(auth(user.token))
      .send({
        messages: [
          userContent('find me dinner'),
          modelFunctionCall('view_cart'),
          userFunctionResponse('view_cart', { cart: { items: [] } })
        ]
      });

    expect(appendRes.status).toBe(201);
    expect(appendRes.body.conversation.version).toBe(2);
    expect(appendRes.body.conversation.last_message_at).not.toBeNull();
    expect(appendRes.body.messages).toHaveLength(3);
    expect(appendRes.body.messages.map((m: { seq: number }) => m.seq)).toEqual([1, 2, 3]);

    const getRes = await request(app)
      .get(`/api/conversations/${conversation.id}`)
      .set(auth(user.token));
    expect(getRes.status).toBe(200);
    expect(getRes.body.conversation.id).toBe(conversation.id);
    expect(getRes.body.messages).toHaveLength(3);
    expect(getRes.body.messages.map((m: { seq: number }) => m.seq)).toEqual([1, 2, 3]);
    expect(getRes.body.messages.map((m: { payload: { role: string } }) => m.payload.role)).toEqual([
      'user',
      'model',
      'user'
    ]);
    expect(
      getRes.body.messages[1].payload.parts[0].function_call.name
    ).toBe('view_cart');

    const secondAppend = await request(app)
      .post(`/api/conversations/${conversation.id}/messages`)
      .set(auth(user.token))
      .send({ messages: [userContent('make it two')] });
    expect(secondAppend.status).toBe(201);
    expect(secondAppend.body.messages[0].seq).toBe(4);
    expect(secondAppend.body.conversation.version).toBe(3);
  });

  it('assigns unique sequence numbers under concurrent appends', async () => {
    const app = createApp(pool);
    const user = await createUser();
    const conversation = await createConversation(user.token);

    const [first, second] = await Promise.all([
      request(app)
        .post(`/api/conversations/${conversation.id}/messages`)
        .set(auth(user.token))
        .send({ messages: [userContent('first concurrent')] }),
      request(app)
        .post(`/api/conversations/${conversation.id}/messages`)
        .set(auth(user.token))
        .send({ messages: [userContent('second a'), userContent('second b')] })
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const getRes = await request(app)
      .get(`/api/conversations/${conversation.id}`)
      .set(auth(user.token));
    expect(getRes.status).toBe(200);
    expect(getRes.body.messages).toHaveLength(3);
    const seqs = getRes.body.messages.map((m: { seq: number }) => m.seq).sort((a: number, b: number) => a - b);
    expect(seqs).toEqual([1, 2, 3]);
    expect(new Set(seqs).size).toBe(3);
  });

  it('rejects unauthorized and cross-user conversation access', async () => {
    const app = createApp(pool);
    const userA = await createUser();
    const userB = await createUser();
    const conversation = await createConversation(userA.token, 'Private');

    expect((await request(app).get('/api/conversations')).status).toBe(401);
    expect((await request(app).post('/api/conversations').send({})).status).toBe(401);
    expect((await request(app).get(`/api/conversations/${conversation.id}`)).status).toBe(401);
    expect(
      (await request(app).post(`/api/conversations/${conversation.id}/messages`).send({ messages: [userContent('hi')] }))
        .status
    ).toBe(401);

    const getByB = await request(app)
      .get(`/api/conversations/${conversation.id}`)
      .set(auth(userB.token));
    expect(getByB.status).toBe(404);
    expect(getByB.body.code).toBe('CONVERSATION_NOT_FOUND');

    const appendByB = await request(app)
      .post(`/api/conversations/${conversation.id}/messages`)
      .set(auth(userB.token))
      .send({ messages: [userContent('intrusion')] });
    expect(appendByB.status).toBe(404);
    expect(appendByB.body.code).toBe('CONVERSATION_NOT_FOUND');

    const listB = await request(app).get('/api/conversations').set(auth(userB.token));
    expect(listB.body.conversations.map((c: { id: string }) => c.id)).not.toContain(conversation.id);

    const getByA = await request(app)
      .get(`/api/conversations/${conversation.id}`)
      .set(auth(userA.token));
    expect(getByA.status).toBe(200);
    expect(getByA.body.messages).toEqual([]);
  });

  it('rejects invalid message payloads, empty batches, oversized payloads, and oversized batches', async () => {
    const app = createApp(pool);
    const user = await createUser();
    const conversation = await createConversation(user.token);

    const invalidPayloads = [
      { role: 'assistant', parts: [{ text: 'hi' }] },
      { role: 'user', parts: 'not-an-array' },
      { role: 'user', parts: [{}] },
      { role: 'model', parts: [{ function_call: { args: {} } }] },
      { role: 'user', parts: [{ function_response: { name: 'view_cart' } }] }
    ];

    for (const payload of invalidPayloads) {
      const res = await request(app)
        .post(`/api/conversations/${conversation.id}/messages`)
        .set(auth(user.token))
        .send({ messages: [payload] });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_MESSAGE_PAYLOAD');
    }

    const emptyBatch = await request(app)
      .post(`/api/conversations/${conversation.id}/messages`)
      .set(auth(user.token))
      .send({ messages: [] });
    expect(emptyBatch.status).toBe(400);

    const oversizedPayload = await request(app)
      .post(`/api/conversations/${conversation.id}/messages`)
      .set(auth(user.token))
      .send({ messages: [userContent('x'.repeat(MAX_MESSAGE_PAYLOAD_BYTES))] });
    expect(oversizedPayload.status).toBe(400);
    expect(oversizedPayload.body.code).toBe('INVALID_MESSAGE_PAYLOAD');

    const oversizedBatch = await request(app)
      .post(`/api/conversations/${conversation.id}/messages`)
      .set(auth(user.token))
      .send({
        messages: Array.from({ length: MAX_MESSAGES_PER_BATCH + 1 }, () => userContent('hi'))
      });
    expect(oversizedBatch.status).toBe(400);

    const getRes = await request(app)
      .get(`/api/conversations/${conversation.id}`)
      .set(auth(user.token));
    expect(getRes.status).toBe(200);
    expect(getRes.body.messages).toEqual([]);
    expect(getRes.body.conversation.version).toBe(1);
    expect(getRes.body.conversation.last_message_at).toBeNull();
  });
});

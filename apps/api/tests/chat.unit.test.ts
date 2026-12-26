import { describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import {
  AgentChatClient,
  AgentServiceError,
  type AgentTurnInput,
  type AgentTurnResponse
} from '../src/modules/chat/agentClient.js';

const CONVERSATION_ID = '00000000-0000-4000-8000-0000000000aa';
const PREVIEW_ID = '223e4567-e89b-42d3-a456-426614174000';
const APPROVAL_ID = '523e4567-e89b-42d3-a456-426614174000';

function emptyPool(): Pool {
  return {
    query: async () => ({ rows: [], rowCount: 0 })
  } as unknown as Pool;
}

function sessionTokenPool(): Pool {
  return {
    query: async () => ({
      rows: [
        {
          token_id: 'token-1',
          user_id: 'user-1',
          token_kind: 'session',
          expires_at: new Date(Date.now() + 60_000),
          revoked_at: null
        }
      ],
      rowCount: 1
    })
  } as unknown as Pool;
}

function agentResponse(overrides: Partial<AgentTurnResponse> = {}): AgentTurnResponse {
  return {
    conversation_id: CONVERSATION_ID,
    text: 'Hello from Genie',
    tool_calls: [{ name: 'view_cart', status: 'ok' }],
    tool_results: [{ name: 'view_cart', response: { cart: { items: [] } } }],
    turns_used: 1,
    limit_exceeded: false,
    persisted_messages: 2,
    ...overrides
  };
}

class FakeAgentClient {
  calls: Array<{ accessToken: string; input: AgentTurnInput }> = [];
  response: AgentTurnResponse = agentResponse();
  error: AgentServiceError | null = null;

  async sendTurn(accessToken: string, input: AgentTurnInput): Promise<AgentTurnResponse> {
    this.calls.push({ accessToken, input });
    if (this.error) {
      throw this.error;
    }
    return this.response;
  }
}

function makeApp(agentClient: FakeAgentClient, pool: Pool = sessionTokenPool()) {
  return createApp(pool, { agentClient: agentClient as unknown as AgentChatClient });
}

function auth(token = 'session-token') {
  return { Authorization: `Bearer ${token}` };
}

describe('chat turn route', () => {
  it('creates a new conversation turn for an authenticated session', async () => {
    const agentClient = new FakeAgentClient();
    const app = makeApp(agentClient);

    const res = await request(app)
      .post('/api/chat/turn')
      .set(auth())
      .send({ message: 'Find me dosa' });

    expect(res.status).toBe(200);
    expect(res.body.conversation_id).toBe(CONVERSATION_ID);
    expect(res.body.text).toBe('Hello from Genie');
    expect(res.body.tool_calls).toEqual([{ name: 'view_cart', status: 'ok' }]);
    expect(agentClient.calls).toHaveLength(1);
    expect(agentClient.calls[0]!.accessToken).toBe('session-token');
    expect(agentClient.calls[0]!.input).toEqual({ message: 'Find me dosa' });
    expect(JSON.stringify(res.body)).not.toContain('session-token');
  });

  it('continues an existing conversation', async () => {
    const agentClient = new FakeAgentClient();
    const app = makeApp(agentClient);

    const res = await request(app)
      .post('/api/chat/turn')
      .set(auth())
      .send({ message: 'Make it two', conversation_id: CONVERSATION_ID });

    expect(res.status).toBe(200);
    expect(agentClient.calls[0]!.input).toEqual({
      message: 'Make it two',
      conversation_id: CONVERSATION_ID
    });
  });

  it('forwards a validated order approval to the agent', async () => {
    const agentClient = new FakeAgentClient();
    const app = makeApp(agentClient);

    const res = await request(app)
      .post('/api/chat/turn')
      .set(auth())
      .send({
        message: 'Confirm and place the order.',
        conversation_id: CONVERSATION_ID,
        order_approval: { preview_id: PREVIEW_ID, approval_id: APPROVAL_ID }
      });

    expect(res.status).toBe(200);
    expect(agentClient.calls[0]!.input).toEqual({
      message: 'Confirm and place the order.',
      conversation_id: CONVERSATION_ID,
      order_approval: { preview_id: PREVIEW_ID, approval_id: APPROVAL_ID }
    });
  });

  it('rejects missing and invalid bearer tokens', async () => {
    const agentClient = new FakeAgentClient();
    const app = makeApp(agentClient, emptyPool());

    const missing = await request(app).post('/api/chat/turn').send({ message: 'hi' });
    expect(missing.status).toBe(401);

    const invalid = await request(app)
      .post('/api/chat/turn')
      .set(auth('bad-token'))
      .send({ message: 'hi' });
    expect(invalid.status).toBe(401);
    expect(agentClient.calls).toHaveLength(0);
  });

  it('rejects invalid request bodies before calling the agent', async () => {
    const agentClient = new FakeAgentClient();
    const app = makeApp(agentClient);

    const cases = [
      {},
      { message: '' },
      { message: 'hi', user_id: 'user-1' },
      { message: 'hi', approval_id: 'approval-1' },
      { message: 'hi', order_approval: { approval_id: 'a', preview_id: 'p' } },
      { message: 'hi', order_approval: { preview_id: PREVIEW_ID } },
      {
        message: 'hi',
        order_approval: { preview_id: PREVIEW_ID, approval_id: APPROVAL_ID, extra: true }
      },
      { message: 'hi', conversation_id: 'not-a-uuid' }
    ];

    for (const body of cases) {
      const res = await request(app).post('/api/chat/turn').set(auth()).send(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }
    expect(agentClient.calls).toHaveLength(0);
  });

  it('maps agent unavailable and timeout failures to safe HTTP errors', async () => {
    const unavailable = new FakeAgentClient();
    unavailable.error = new AgentServiceError('AGENT_UNAVAILABLE', 'Agent service unavailable', 502);
    const unavailableApp = makeApp(unavailable);
    const unavailableRes = await request(unavailableApp)
      .post('/api/chat/turn')
      .set(auth())
      .send({ message: 'hi' });
    expect(unavailableRes.status).toBe(502);
    expect(unavailableRes.body.code).toBe('AGENT_UNAVAILABLE');
    expect(JSON.stringify(unavailableRes.body)).not.toContain('session-token');

    const timeout = new FakeAgentClient();
    timeout.error = new AgentServiceError('AGENT_TIMEOUT', 'Agent service timed out', 504);
    const timeoutApp = makeApp(timeout);
    const timeoutRes = await request(timeoutApp)
      .post('/api/chat/turn')
      .set(auth())
      .send({ message: 'hi' });
    expect(timeoutRes.status).toBe(504);
    expect(timeoutRes.body.code).toBe('AGENT_TIMEOUT');
  });

  it('maps agent domain errors to safe HTTP errors', async () => {
    const agentClient = new FakeAgentClient();
    agentClient.error = new AgentServiceError('CONVERSATION_NOT_FOUND', 'Conversation not found', 404);
    const app = makeApp(agentClient);

    const res = await request(app)
      .post('/api/chat/turn')
      .set(auth())
      .send({ message: 'hi', conversation_id: CONVERSATION_ID });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Conversation not found', code: 'CONVERSATION_NOT_FOUND' });
    expect(JSON.stringify(res.body)).not.toContain('session-token');
  });
});

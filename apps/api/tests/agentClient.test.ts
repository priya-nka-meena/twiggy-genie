import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../src/config/env.js';
import { AgentChatClient, AgentServiceError } from '../src/modules/chat/agentClient.js';

const BASE_ENV = {
  AGENT_SERVICE_URL: 'http://agent.test/',
  AGENT_INTERNAL_SECRET: 'internal-secret',
  AGENT_READ_TIMEOUT_SECONDS: 1
} as AppEnv;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

describe('AgentChatClient', () => {
  it('forwards bearer token and internal secret without leaking them in the result', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(200, {
        conversation_id: 'conv-1',
        text: 'ok',
        tool_calls: [],
        tool_results: [],
        turns_used: 1,
        limit_exceeded: false,
        persisted_messages: 2,
        unexpected: 'strip-me'
      });
    }) as typeof fetch;

    const client = new AgentChatClient(BASE_ENV, fetchImpl);
    const result = await client.sendTurn('user-token', { message: 'hi' });

    expect(result.conversation_id).toBe('conv-1');
    expect(result).not.toHaveProperty('unexpected');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://agent.test/internal/chat/turn');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer user-token');
    expect(headers['x-agent-internal-secret']).toBe('internal-secret');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ message: 'hi' });
    expect(JSON.stringify(result)).not.toContain('user-token');
    expect(JSON.stringify(result)).not.toContain('internal-secret');
  });

  it('forwards order_approval to the agent service', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(200, {
        conversation_id: 'conv-1',
        text: 'ok',
        tool_calls: [],
        tool_results: [],
        turns_used: 1,
        limit_exceeded: false
      });
    }) as typeof fetch;

    const client = new AgentChatClient(BASE_ENV, fetchImpl);
    await client.sendTurn('user-token', {
      message: 'Confirm and place the order.',
      conversation_id: 'conv-1',
      order_approval: {
        preview_id: '223e4567-e89b-42d3-a456-426614174000',
        approval_id: '523e4567-e89b-42d3-a456-426614174000'
      }
    });

    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      message: 'Confirm and place the order.',
      conversation_id: 'conv-1',
      order_approval: {
        preview_id: '223e4567-e89b-42d3-a456-426614174000',
        approval_id: '523e4567-e89b-42d3-a456-426614174000'
      }
    });
  });

  it('returns 503 when agent service is not configured', async () => {
    const client = new AgentChatClient({} as AppEnv);
    await expect(client.sendTurn('user-token', { message: 'hi' })).rejects.toMatchObject({
      code: 'AGENT_NOT_CONFIGURED',
      statusCode: 503
    });
  });

  it('maps timeouts and network failures to safe errors', async () => {
    const timeoutFetch = (async () => {
      const error = new Error('timed out');
      error.name = 'TimeoutError';
      throw error;
    }) as typeof fetch;
    const timeoutClient = new AgentChatClient(BASE_ENV, timeoutFetch);
    await expect(timeoutClient.sendTurn('user-token', { message: 'hi' })).rejects.toMatchObject({
      code: 'AGENT_TIMEOUT',
      statusCode: 504
    });

    const networkFetch = (async () => {
      throw new Error('connect failed');
    }) as typeof fetch;
    const networkClient = new AgentChatClient(BASE_ENV, networkFetch);
    await expect(networkClient.sendTurn('user-token', { message: 'hi' })).rejects.toMatchObject({
      code: 'AGENT_UNAVAILABLE',
      statusCode: 502
    });
  });

  it('maps agent error responses without exposing the bearer token', async () => {
    const fetchImpl = (async () =>
      jsonResponse(404, { error: 'Conversation not found', code: 'CONVERSATION_NOT_FOUND' })) as typeof fetch;
    const client = new AgentChatClient(BASE_ENV, fetchImpl);

    try {
      await client.sendTurn('user-token', { message: 'hi', conversation_id: 'conv-1' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AgentServiceError);
      const serviceError = error as AgentServiceError;
      expect(serviceError.code).toBe('CONVERSATION_NOT_FOUND');
      expect(serviceError.statusCode).toBe(404);
      expect(serviceError.message).not.toContain('user-token');
    }
  });

  it('rejects invalid agent success responses', async () => {
    const fetchImpl = (async () => jsonResponse(200, { conversation_id: 'conv-1' })) as typeof fetch;
    const client = new AgentChatClient(BASE_ENV, fetchImpl);
    await expect(client.sendTurn('user-token', { message: 'hi' })).rejects.toMatchObject({
      code: 'AGENT_INVALID_RESPONSE',
      statusCode: 502
    });
  });
});

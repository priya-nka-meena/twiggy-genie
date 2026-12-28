import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ApiError, approveCheckoutPreview, getConversation, listConversations, sendChatTurn } from './api';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  }) as typeof fetch;
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    }
  };
}

test('sendChatTurn creates a new conversation without conversation_id', async () => {
  const mock = mockFetch(() =>
    jsonResponse(200, {
      conversation_id: 'conv-new',
      text: 'Hello',
      tool_calls: [],
      tool_results: [],
      turns_used: 1,
      limit_exceeded: false,
      persisted_messages: 2
    })
  );
  try {
    const result = await sendChatTurn('user-token', { message: 'I want dosa' });
    assert.equal(result.conversation_id, 'conv-new');
    assert.equal(result.text, 'Hello');
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls[0]!.url, '/api/chat/turn');
    const headers = mock.calls[0]!.init?.headers as Record<string, string>;
    assert.equal(headers.authorization, 'Bearer user-token');
    assert.deepEqual(JSON.parse(String(mock.calls[0]!.init?.body)), { message: 'I want dosa' });
  } finally {
    mock.restore();
  }
});

test('sendChatTurn continues an existing conversation', async () => {
  const mock = mockFetch(() =>
    jsonResponse(200, {
      conversation_id: 'conv-existing',
      text: 'Added one.',
      tool_calls: [{ name: 'add_to_cart', status: 'ok' }],
      tool_results: [{ name: 'add_to_cart', response: { cart: { items: [] } } }],
      turns_used: 2,
      limit_exceeded: false
    })
  );
  try {
    const result = await sendChatTurn('user-token', {
      message: 'Make it two',
      conversation_id: 'conv-existing'
    });
    assert.equal(result.conversation_id, 'conv-existing');
    assert.deepEqual(JSON.parse(String(mock.calls[0]!.init?.body)), {
      message: 'Make it two',
      conversation_id: 'conv-existing'
    });
  } finally {
    mock.restore();
  }
});

test('sendChatTurn forwards order_approval for confirmed orders', async () => {
  const mock = mockFetch(() =>
    jsonResponse(200, {
      conversation_id: 'conv-order',
      text: 'Order placed.',
      tool_calls: [{ name: 'place_order', status: 'ok' }],
      tool_results: [{ name: 'place_order', response: { order: { id: 'order-1' } } }],
      turns_used: 2,
      limit_exceeded: false
    })
  );
  try {
    await sendChatTurn('user-token', {
      message: 'Confirm and place the order.',
      conversation_id: 'conv-order',
      order_approval: {
        preview_id: '223e4567-e89b-42d3-a456-426614174000',
        approval_id: '523e4567-e89b-42d3-a456-426614174000'
      }
    });
    assert.deepEqual(JSON.parse(String(mock.calls[0]!.init?.body)), {
      message: 'Confirm and place the order.',
      conversation_id: 'conv-order',
      order_approval: {
        preview_id: '223e4567-e89b-42d3-a456-426614174000',
        approval_id: '523e4567-e89b-42d3-a456-426614174000'
      }
    });
  } finally {
    mock.restore();
  }
});

test('sendChatTurn forwards high-value acknowledgement in order_approval', async () => {
  const mock = mockFetch(() =>
    jsonResponse(200, {
      conversation_id: 'conv-order',
      text: 'Order placed.',
      tool_calls: [{ name: 'place_order', status: 'ok' }],
      tool_results: [{ name: 'place_order', response: { order: { id: 'order-1' } } }],
      turns_used: 2,
      limit_exceeded: false
    })
  );
  try {
    await sendChatTurn('user-token', {
      message: 'Confirm and place the order.',
      order_approval: {
        preview_id: '223e4567-e89b-42d3-a456-426614174000',
        approval_id: '523e4567-e89b-42d3-a456-426614174000',
        high_value_acknowledged: true
      }
    });
    assert.deepEqual(JSON.parse(String(mock.calls[0]!.init?.body)), {
      message: 'Confirm and place the order.',
      order_approval: {
        preview_id: '223e4567-e89b-42d3-a456-426614174000',
        approval_id: '523e4567-e89b-42d3-a456-426614174000',
        high_value_acknowledged: true
      }
    });
  } finally {
    mock.restore();
  }
});

test('approveCheckoutPreview posts to the approval endpoint with auth', async () => {
  const mock = mockFetch(() =>
    jsonResponse(201, {
      approval: {
        id: '523e4567-e89b-42d3-a456-426614174000',
        preview_id: '223e4567-e89b-42d3-a456-426614174000',
        expires_at: '2026-12-26T06:00:00.000Z'
      }
    })
  );
  try {
    const result = await approveCheckoutPreview('user-token', '223e4567-e89b-42d3-a456-426614174000');
    assert.equal(result.approval.preview_id, '223e4567-e89b-42d3-a456-426614174000');
    assert.equal(mock.calls[0]!.url, '/api/checkout/previews/223e4567-e89b-42d3-a456-426614174000/approve');
    const headers = mock.calls[0]!.init?.headers as Record<string, string>;
    assert.equal(headers.authorization, 'Bearer user-token');
  } finally {
    mock.restore();
  }
});

test('sendChatTurn maps API errors safely', async () => {
  const mock = mockFetch(() => jsonResponse(404, { error: 'Conversation not found', code: 'CONVERSATION_NOT_FOUND' }));
  try {
    await assert.rejects(
      sendChatTurn('user-token', { message: 'hi', conversation_id: 'missing' }),
      (error: unknown) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.status, 404);
        assert.equal(error.code, 'CONVERSATION_NOT_FOUND');
        assert.equal(error.message, 'Conversation not found');
        return true;
      }
    );
  } finally {
    mock.restore();
  }
});

test('conversation APIs use bearer auth and return payloads', async () => {
  const mock = mockFetch((url) => {
    if (url === '/api/conversations') {
      return jsonResponse(200, {
        conversations: [{ id: 'conv-1', title: null, version: 1, last_message_at: null, created_at: '', updated_at: '' }],
        count: 1
      });
    }
    return jsonResponse(200, {
      conversation: { id: 'conv-1', title: null, version: 1, last_message_at: null, created_at: '', updated_at: '' },
      messages: []
    });
  });
  try {
    const list = await listConversations('user-token');
    assert.equal(list.conversations[0]!.id, 'conv-1');
    const detail = await getConversation('user-token', 'conv-1');
    assert.equal(detail.conversation.id, 'conv-1');
    assert.equal(mock.calls.length, 2);
    for (const call of mock.calls) {
      const headers = call.init?.headers as Record<string, string>;
      assert.equal(headers.authorization, 'Bearer user-token');
    }
  } finally {
    mock.restore();
  }
});

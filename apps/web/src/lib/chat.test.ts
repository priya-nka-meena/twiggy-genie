import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConversationMessage } from './api';
import { decodeConversationMessages } from './chat';

function message(seq: number, payload: unknown): ConversationMessage {
  return {
    id: `m-${seq}`,
    conversation_id: 'conv-1',
    seq,
    payload,
    created_at: ''
  };
}

test('decodeConversationMessages restores user, assistant, tool call, and tool result history', () => {
  const ui = decodeConversationMessages([
    message(4, { role: 'model', parts: [{ text: 'Added one dosa.' }] }),
    message(2, { role: 'model', parts: [{ function_call: { name: 'add_to_cart', args: { dish_id: 'D0001' } } }] }),
    message(1, { role: 'user', parts: [{ text: 'Add one dosa' }] }),
    message(3, {
      role: 'user',
      parts: [{ function_response: { name: 'add_to_cart', response: { cart: { items: [{ dish_name: 'Dosa' }] } } } }]
    })
  ]);

  assert.equal(ui.length, 3);
  assert.equal(ui[0]!.role, 'user');
  assert.equal(ui[0]!.text, 'Add one dosa');
  assert.equal(ui[1]!.role, 'assistant');
  assert.equal(ui[1]!.toolCalls[0]!.name, 'add_to_cart');
  assert.equal(ui[1]!.toolResults[0]!.name, 'add_to_cart');
  assert.equal(ui[2]!.role, 'assistant');
  assert.equal(ui[2]!.text, 'Added one dosa.');
});

test('decodeConversationMessages ignores empty and unknown payloads', () => {
  const ui = decodeConversationMessages([
    message(1, { role: 'user', parts: [{ text: '   ' }] }),
    message(2, { role: 'model', parts: [] }),
    message(3, { role: 'system', parts: [{ text: 'ignore me' }] }),
    message(4, { role: 'user', parts: [{ text: 'Real message' }] })
  ]);

  assert.equal(ui.length, 1);
  assert.equal(ui[0]!.text, 'Real message');
});

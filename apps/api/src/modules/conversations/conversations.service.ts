import type { Pool } from 'pg';
import { withTransaction } from '../../db/pool.js';
import {
  findConversationByIdAndUserId,
  getNextConversationMessageSeq,
  insertConversation,
  insertConversationMessage,
  listConversationMessagesByConversationId,
  listConversationsByUserId,
  lockConversationByIdAndUserId,
  toConversationDTO,
  toConversationMessageDTO,
  touchConversationAfterAppend,
  type ConversationMessageRow
} from './conversations.repo.js';
import {
  MAX_BATCH_PAYLOAD_BYTES,
  MAX_CONVERSATIONS_LIST_LIMIT,
  MAX_MESSAGE_PAYLOAD_BYTES,
  MAX_MESSAGES_PER_BATCH,
  MAX_PARTS_PER_MESSAGE,
  type ConversationDTO,
  type ConversationMessageDTO,
  type ConversationWithMessagesDTO,
  type CreateConversationInput
} from './conversations.types.js';

export class ConversationError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'ConversationError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidPayload(reason: string): never {
  throw new ConversationError(400, 'INVALID_MESSAGE_PAYLOAD', reason);
}

function assertValidGeminiContentPayload(payload: unknown): asserts payload is Record<string, unknown> {
  if (!isPlainObject(payload)) {
    invalidPayload('Message payload must be a Gemini content object');
  }

  const role = payload.role;
  if (role !== 'user' && role !== 'model') {
    invalidPayload("Message payload role must be 'user' or 'model'");
  }

  const parts = payload.parts;
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAX_PARTS_PER_MESSAGE) {
    invalidPayload(`Message payload parts must be an array of 1-${MAX_PARTS_PER_MESSAGE} items`);
  }

  for (const part of parts) {
    if (!isPlainObject(part)) {
      invalidPayload('Each message part must be an object');
    }

    const hasText = typeof part.text === 'string';
    const functionCall = part.function_call;
    const functionResponse = part.function_response;
    const hasFunctionCall = isPlainObject(functionCall);
    const hasFunctionResponse = isPlainObject(functionResponse);
    const recognized = [hasText, hasFunctionCall, hasFunctionResponse].filter(Boolean).length;

    if (recognized !== 1) {
      invalidPayload('Each message part must contain exactly one of text, function_call, or function_response');
    }

    if (hasFunctionCall) {
      const name = functionCall.name;
      if (typeof name !== 'string' || name.trim().length === 0) {
        invalidPayload('function_call.name must be a non-empty string');
      }
      if (functionCall.args !== undefined && !isPlainObject(functionCall.args)) {
        invalidPayload('function_call.args must be an object when present');
      }
    }

    if (hasFunctionResponse) {
      const name = functionResponse.name;
      if (typeof name !== 'string' || name.trim().length === 0) {
        invalidPayload('function_response.name must be a non-empty string');
      }
      if (functionResponse.response === undefined) {
        invalidPayload('function_response.response is required');
      }
    }
  }

  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_MESSAGE_PAYLOAD_BYTES) {
    invalidPayload(`Message payload exceeds ${MAX_MESSAGE_PAYLOAD_BYTES} bytes`);
  }
}

function validateMessageBatch(messages: unknown[]): Record<string, unknown>[] {
  if (messages.length === 0) {
    throw new ConversationError(400, 'INVALID_MESSAGE_BATCH', 'messages must contain at least one message');
  }
  if (messages.length > MAX_MESSAGES_PER_BATCH) {
    throw new ConversationError(
      400,
      'INVALID_MESSAGE_BATCH',
      `messages batch cannot exceed ${MAX_MESSAGES_PER_BATCH} items`
    );
  }

  const validated = messages.map((payload, index) => {
    try {
      assertValidGeminiContentPayload(payload);
      return payload;
    } catch (error) {
      if (error instanceof ConversationError) {
        throw new ConversationError(error.statusCode, error.code, `messages[${index}]: ${error.message}`);
      }
      throw error;
    }
  });

  const totalBytes = validated.reduce(
    (sum, payload) => sum + Buffer.byteLength(JSON.stringify(payload), 'utf8'),
    0
  );
  if (totalBytes > MAX_BATCH_PAYLOAD_BYTES) {
    throw new ConversationError(
      400,
      'INVALID_MESSAGE_BATCH',
      `messages batch payload exceeds ${MAX_BATCH_PAYLOAD_BYTES} bytes`
    );
  }

  return validated;
}

export async function createConversation(
  pool: Pool,
  userId: string,
  input: CreateConversationInput
): Promise<ConversationDTO> {
  const title = input.title !== null && input.title.trim().length > 0 ? input.title.trim() : null;

  return withTransaction(pool, async (client) => {
    const row = await insertConversation(client, { userId, title });
    return toConversationDTO(row);
  });
}

export async function listConversations(
  pool: Pool,
  userId: string
): Promise<ConversationDTO[]> {
  const rows = await listConversationsByUserId(pool, userId, MAX_CONVERSATIONS_LIST_LIMIT);
  return rows.map(toConversationDTO);
}

export async function getConversationWithMessages(
  pool: Pool,
  userId: string,
  conversationId: string
): Promise<ConversationWithMessagesDTO> {
  const conversation = await findConversationByIdAndUserId(pool, conversationId, userId);
  if (!conversation) {
    throw new ConversationError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
  }

  const messages = await listConversationMessagesByConversationId(pool, conversationId);
  return {
    conversation: toConversationDTO(conversation),
    messages: messages.map(toConversationMessageDTO)
  };
}

export async function appendConversationMessages(
  pool: Pool,
  userId: string,
  conversationId: string,
  messages: unknown[]
): Promise<{ conversation: ConversationDTO; messages: ConversationMessageDTO[] }> {
  const validated = validateMessageBatch(messages);

  return withTransaction(pool, async (client) => {
    const conversation = await lockConversationByIdAndUserId(client, conversationId, userId);
    if (!conversation) {
      throw new ConversationError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    }

    let nextSeq = await getNextConversationMessageSeq(client, conversationId);
    const inserted: ConversationMessageDTO[] = [];
    for (const payload of validated) {
      const row: ConversationMessageRow = await insertConversationMessage(client, {
        conversationId,
        seq: nextSeq,
        payload
      });
      inserted.push(toConversationMessageDTO(row));
      nextSeq += 1;
    }

    const updated = await touchConversationAfterAppend(client, conversationId);
    return {
      conversation: toConversationDTO(updated),
      messages: inserted
    };
  });
}

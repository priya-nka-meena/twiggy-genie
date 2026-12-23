import type { Pool, PoolClient } from 'pg';
import type { ConversationDTO, ConversationMessageDTO } from './conversations.types.js';

type Queryable = Pool | PoolClient;

export interface ConversationRow {
  id: string;
  user_id: string;
  title: string | null;
  version: number;
  last_message_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ConversationMessageRow {
  id: string;
  conversation_id: string;
  seq: number | string;
  payload: unknown;
  created_at: Date;
}

export function toConversationDTO(row: ConversationRow): ConversationDTO {
  return {
    id: row.id,
    title: row.title,
    version: row.version,
    last_message_at: row.last_message_at ? row.last_message_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString()
  };
}

export function toConversationMessageDTO(row: ConversationMessageRow): ConversationMessageDTO {
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    seq: Number(row.seq),
    payload: row.payload,
    created_at: row.created_at.toISOString()
  };
}

export async function insertConversation(
  client: PoolClient,
  input: { userId: string; title: string | null }
): Promise<ConversationRow> {
  const result = await client.query<ConversationRow>(
    `
    INSERT INTO conversations (user_id, title)
    VALUES ($1, $2)
    RETURNING id, user_id, title, version, last_message_at, created_at, updated_at
    `,
    [input.userId, input.title]
  );
  return result.rows[0]!;
}

export async function listConversationsByUserId(
  db: Queryable,
  userId: string,
  limit: number
): Promise<ConversationRow[]> {
  const result = await db.query<ConversationRow>(
    `
    SELECT id, user_id, title, version, last_message_at, created_at, updated_at
    FROM conversations
    WHERE user_id = $1
    ORDER BY updated_at DESC, created_at DESC
    LIMIT $2
    `,
    [userId, limit]
  );
  return result.rows;
}

export async function findConversationByIdAndUserId(
  db: Queryable,
  conversationId: string,
  userId: string
): Promise<ConversationRow | null> {
  const result = await db.query<ConversationRow>(
    `
    SELECT id, user_id, title, version, last_message_at, created_at, updated_at
    FROM conversations
    WHERE id = $1 AND user_id = $2
    `,
    [conversationId, userId]
  );
  return result.rows[0] ?? null;
}

export async function lockConversationByIdAndUserId(
  client: PoolClient,
  conversationId: string,
  userId: string
): Promise<ConversationRow | null> {
  const result = await client.query<ConversationRow>(
    `
    SELECT id, user_id, title, version, last_message_at, created_at, updated_at
    FROM conversations
    WHERE id = $1 AND user_id = $2
    FOR UPDATE
    `,
    [conversationId, userId]
  );
  return result.rows[0] ?? null;
}

export async function getNextConversationMessageSeq(
  client: PoolClient,
  conversationId: string
): Promise<number> {
  const result = await client.query<{ next_seq: number | string }>(
    `
    SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq
    FROM conversation_messages
    WHERE conversation_id = $1
    `,
    [conversationId]
  );
  return Number(result.rows[0]?.next_seq ?? 1);
}

export async function insertConversationMessage(
  client: PoolClient,
  input: { conversationId: string; seq: number; payload: unknown }
): Promise<ConversationMessageRow> {
  const result = await client.query<ConversationMessageRow>(
    `
    INSERT INTO conversation_messages (conversation_id, seq, payload)
    VALUES ($1, $2, $3::jsonb)
    RETURNING id, conversation_id, seq, payload, created_at
    `,
    [input.conversationId, input.seq, JSON.stringify(input.payload)]
  );
  return result.rows[0]!;
}

export async function touchConversationAfterAppend(
  client: PoolClient,
  conversationId: string
): Promise<ConversationRow> {
  const result = await client.query<ConversationRow>(
    `
    UPDATE conversations
    SET last_message_at = NOW(), updated_at = NOW(), version = version + 1
    WHERE id = $1
    RETURNING id, user_id, title, version, last_message_at, created_at, updated_at
    `,
    [conversationId]
  );
  return result.rows[0]!;
}

export async function listConversationMessagesByConversationId(
  db: Queryable,
  conversationId: string
): Promise<ConversationMessageRow[]> {
  const result = await db.query<ConversationMessageRow>(
    `
    SELECT id, conversation_id, seq, payload, created_at
    FROM conversation_messages
    WHERE conversation_id = $1
    ORDER BY seq ASC
    `,
    [conversationId]
  );
  return result.rows;
}

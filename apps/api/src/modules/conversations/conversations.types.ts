export const MAX_CONVERSATION_TITLE_LENGTH = 200;
export const MAX_CONVERSATIONS_LIST_LIMIT = 100;
export const MAX_MESSAGES_PER_BATCH = 50;
export const MAX_MESSAGE_PAYLOAD_BYTES = 256 * 1024;
export const MAX_BATCH_PAYLOAD_BYTES = 1024 * 1024;
export const MAX_PARTS_PER_MESSAGE = 50;

export interface ConversationDTO {
  id: string;
  title: string | null;
  version: number;
  last_message_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConversationMessageDTO {
  id: string;
  conversation_id: string;
  seq: number;
  payload: unknown;
  created_at: string;
}

export interface ConversationWithMessagesDTO {
  conversation: ConversationDTO;
  messages: ConversationMessageDTO[];
}

export interface CreateConversationInput {
  title: string | null;
}

export interface AppendConversationMessagesInput {
  messages: unknown[];
}

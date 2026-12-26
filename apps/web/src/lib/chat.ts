import type { ConversationMessage, ToolCallMeta, ToolResultMeta } from './api';

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  toolCalls: ToolCallMeta[];
  toolResults: ToolResultMeta[];
}

type PayloadPart = Record<string, unknown>;
type PayloadContent = {
  role?: unknown;
  parts?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function partsOf(payload: unknown): PayloadPart[] {
  const content = asRecord(payload) as PayloadContent | null;
  if (!content || !Array.isArray(content.parts)) {
    return [];
  }
  return content.parts.map(asRecord).filter((part): part is PayloadPart => part !== null);
}

function roleOf(payload: unknown): string | null {
  const content = asRecord(payload) as PayloadContent | null;
  return typeof content?.role === 'string' ? content.role : null;
}

function textFromParts(parts: PayloadPart[]): string {
  return parts
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .filter((text) => text.length > 0)
    .join('\n')
    .trim();
}

function functionCallsFromParts(parts: PayloadPart[]): ToolCallMeta[] {
  const calls: ToolCallMeta[] = [];
  for (const part of parts) {
    const call = asRecord(part.function_call);
    if (!call) {
      continue;
    }
    const name = typeof call.name === 'string' ? call.name : '';
    if (name) {
      calls.push({ name, status: 'recorded' });
    }
  }
  return calls;
}

function functionResponsesFromParts(parts: PayloadPart[]): ToolResultMeta[] {
  const results: ToolResultMeta[] = [];
  for (const part of parts) {
    const response = asRecord(part.function_response);
    if (!response) {
      continue;
    }
    const name = typeof response.name === 'string' ? response.name : '';
    if (name) {
      results.push({ name, response: response.response });
    }
  }
  return results;
}

function hasFunctionResponse(parts: PayloadPart[]): boolean {
  return parts.some((part) => asRecord(part.function_response) !== null);
}

export function decodeConversationMessages(messages: ConversationMessage[]): UiMessage[] {
  const ordered = [...messages].sort((a, b) => a.seq - b.seq);
  const ui: UiMessage[] = [];
  let counter = 0;

  const nextId = (prefix: string) => `${prefix}-${counter++}`;
  const lastAssistant = () => {
    for (let index = ui.length - 1; index >= 0; index -= 1) {
      if (ui[index]!.role === 'assistant') {
        return ui[index]!;
      }
    }
    return null;
  };

  for (const message of ordered) {
    const parts = partsOf(message.payload);
    const role = roleOf(message.payload);
    const text = textFromParts(parts);
    const toolCalls = functionCallsFromParts(parts);
    const toolResults = functionResponsesFromParts(parts);

    if (role === 'user') {
      if (hasFunctionResponse(parts)) {
        const target = lastAssistant();
        if (target) {
          target.toolResults.push(...toolResults);
        } else if (toolResults.length > 0) {
          ui.push({
            id: nextId('assistant'),
            role: 'assistant',
            text: '',
            toolCalls: [],
            toolResults
          });
        }
        continue;
      }
      if (text) {
        ui.push({ id: nextId('user'), role: 'user', text, toolCalls: [], toolResults: [] });
      }
      continue;
    }

    if (role === 'model') {
      if (!text && toolCalls.length === 0) {
        continue;
      }
      ui.push({
        id: nextId('assistant'),
        role: 'assistant',
        text,
        toolCalls,
        toolResults: []
      });
    }
  }

  return ui;
}

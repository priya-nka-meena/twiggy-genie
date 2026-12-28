import { z } from 'zod';
import type { AppEnv } from '../../config/env.js';

export interface AgentOrderApproval {
  preview_id: string;
  approval_id: string;
  high_value_acknowledged?: true | undefined;
}

export interface AgentTurnInput {
  message: string;
  conversation_id?: string;
  order_approval?: AgentOrderApproval;
}

export interface AgentTurnResponse {
  conversation_id: string;
  text: string;
  tool_calls: unknown[];
  tool_results: unknown[];
  turns_used: number;
  limit_exceeded: boolean;
  persisted_messages?: number | undefined;
}

export class AgentServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'AgentServiceError';
  }
}

const agentTurnResponseSchema = z.object({
  conversation_id: z.string().min(1),
  text: z.string(),
  tool_calls: z.array(z.unknown()),
  tool_results: z.array(z.unknown()),
  turns_used: z.number().int().nonnegative(),
  limit_exceeded: z.boolean(),
  persisted_messages: z.number().int().nonnegative().optional()
});

export class AgentChatClient {
  constructor(
    private readonly env: AppEnv,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async sendTurn(accessToken: string, input: AgentTurnInput): Promise<AgentTurnResponse> {
    if (!this.env.AGENT_SERVICE_URL || !this.env.AGENT_INTERNAL_SECRET) {
      throw new AgentServiceError('AGENT_NOT_CONFIGURED', 'Agent service is not configured', 503);
    }

    const baseUrl = this.env.AGENT_SERVICE_URL.replace(/\/+$/, '');
    const body: Record<string, unknown> = { message: input.message };
    if (input.conversation_id !== undefined) {
      body.conversation_id = input.conversation_id;
    }
    if (input.order_approval !== undefined) {
      body.order_approval = input.order_approval;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${baseUrl}/internal/chat/turn`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${accessToken}`,
          'x-agent-internal-secret': this.env.AGENT_INTERNAL_SECRET
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.env.AGENT_READ_TIMEOUT_SECONDS * 1000)
      });
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new AgentServiceError('AGENT_TIMEOUT', 'Agent service timed out', 504);
      }
      throw new AgentServiceError('AGENT_UNAVAILABLE', 'Agent service unavailable', 502);
    }

    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const code =
        typeof data === 'object' && data !== null && 'code' in data && typeof data.code === 'string'
          ? data.code
          : 'AGENT_ERROR';
      const message =
        typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
          ? data.error
          : 'Agent request failed';
      const statusCode = response.status >= 500 ? 502 : response.status;
      throw new AgentServiceError(code, message, statusCode);
    }

    const parsed = agentTurnResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new AgentServiceError('AGENT_INVALID_RESPONSE', 'Agent service returned an invalid response', 502);
    }
    return parsed.data;
  }
}

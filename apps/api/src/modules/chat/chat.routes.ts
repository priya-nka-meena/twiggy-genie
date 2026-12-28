import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { AgentChatClient, AgentServiceError } from './agentClient.js';

const orderApprovalSchema = z
  .object({
    preview_id: z.string().uuid(),
    approval_id: z.string().uuid(),
    high_value_acknowledged: z.literal(true).optional()
  })
  .strict();

const chatTurnSchema = z
  .object({
    message: z.string().trim().min(1).max(4000),
    conversation_id: z.string().uuid().optional(),
    order_approval: orderApprovalSchema.optional()
  })
  .strict();

function bearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export function createChatRouter(pool: Pool, agentClient: AgentChatClient): Router {
  const router = Router();
  const auth = requireAuth(pool);

  router.post('/turn', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = chatTurnSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid chat turn payload', code: 'VALIDATION_ERROR' });
        return;
      }

      const accessToken = bearerToken(req);
      if (!accessToken) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      const result = await agentClient.sendTurn(accessToken, {
        message: parsed.data.message,
        ...(parsed.data.conversation_id !== undefined
          ? { conversation_id: parsed.data.conversation_id }
          : {}),
        ...(parsed.data.order_approval !== undefined
          ? { order_approval: parsed.data.order_approval }
          : {})
      });
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AgentServiceError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      next(error);
    }
  });

  return router;
}

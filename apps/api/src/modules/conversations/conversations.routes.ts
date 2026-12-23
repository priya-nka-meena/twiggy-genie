import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import {
  appendConversationMessages,
  ConversationError,
  createConversation,
  getConversationWithMessages,
  listConversations
} from './conversations.service.js';
import { MAX_CONVERSATION_TITLE_LENGTH, MAX_MESSAGES_PER_BATCH } from './conversations.types.js';

const uuidSchema = z.string().uuid();

const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(MAX_CONVERSATION_TITLE_LENGTH).optional()
});

const appendMessagesSchema = z.object({
  messages: z.array(z.unknown()).min(1).max(MAX_MESSAGES_PER_BATCH)
});

function handleConversationError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ConversationError) {
    res.status(error.statusCode).json({
      error: error.message,
      code: error.code
    });
    return;
  }
  next(error);
}

export function createConversationsRouter(pool: Pool): Router {
  const router = Router();
  const auth = requireAuth(pool);

  router.post('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createConversationSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid conversation payload',
          code: 'VALIDATION_ERROR',
          details: parsed.error.flatten()
        });
        return;
      }

      const conversation = await createConversation(pool, req.auth!.userId, {
        title: parsed.data.title ?? null
      });
      res.status(201).json({ conversation });
    } catch (error) {
      handleConversationError(error, res, next);
    }
  });

  router.get('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const conversations = await listConversations(pool, req.auth!.userId);
      res.status(200).json({ conversations, count: conversations.length });
    } catch (error) {
      handleConversationError(error, res, next);
    }
  });

  router.get('/:id', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = uuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid conversation id format', code: 'VALIDATION_ERROR' });
        return;
      }

      const result = await getConversationWithMessages(pool, req.auth!.userId, idCheck.data);
      res.status(200).json(result);
    } catch (error) {
      handleConversationError(error, res, next);
    }
  });

  router.post('/:id/messages', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = uuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid conversation id format', code: 'VALIDATION_ERROR' });
        return;
      }

      const parsed = appendMessagesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid messages payload',
          code: 'VALIDATION_ERROR',
          details: parsed.error.flatten()
        });
        return;
      }

      const result = await appendConversationMessages(
        pool,
        req.auth!.userId,
        idCheck.data,
        parsed.data.messages
      );
      res.status(201).json(result);
    } catch (error) {
      handleConversationError(error, res, next);
    }
  });

  return router;
}

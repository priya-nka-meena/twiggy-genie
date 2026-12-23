import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { CheckoutError, createCheckoutPreview, createOrderApproval } from './checkout.service.js';

const previewIdSchema = z.string().uuid();

function handleCheckoutError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof CheckoutError) {
    res.status(error.statusCode).json({
      error: error.message,
      code: error.code,
      ...(error.violations !== undefined ? { violations: error.violations } : {})
    });
    return;
  }
  next(error);
}

export function createCheckoutRouter(
  pool: Pool,
  now: () => Date = () => new Date()
): Router {
  const router = Router();
  const auth = requireAuth(pool);

  router.post('/preview', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const preview = await createCheckoutPreview(pool, req.auth!.userId, now);
      res.status(201).json({ preview });
    } catch (error) {
      handleCheckoutError(error, res, next);
    }
  });

  router.post('/previews/:previewId/approve', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.auth!.tokenKind !== 'session') {
        res.status(403).json({
          error: 'Order approval requires an authenticated user session',
          code: 'SESSION_REQUIRED'
        });
        return;
      }
      const idCheck = previewIdSchema.safeParse(req.params.previewId);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid preview id format', code: 'VALIDATION_ERROR' });
        return;
      }
      const approval = await createOrderApproval(pool, req.auth!.userId, idCheck.data, now);
      res.status(201).json({ approval });
    } catch (error) {
      handleCheckoutError(error, res, next);
    }
  });

  return router;
}

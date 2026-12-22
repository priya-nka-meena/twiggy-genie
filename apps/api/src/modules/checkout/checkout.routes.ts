import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { CheckoutError, createCheckoutPreview } from './checkout.service.js';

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

  return router;
}

import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { OrderError, cancelUserOrder, getUserOrder, listUserOrders, placeOrder } from './orders.service.js';

const placeOrderSchema = z.object({
  preview_id: z.string().uuid(),
  approval_id: z.string().uuid(),
  confirm: z.literal(true),
  high_value_acknowledged: z.literal(true).optional()
});

const orderIdSchema = z.string().uuid();

function handleOrderError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof OrderError) {
    res.status(error.statusCode).json({
      error: error.message,
      code: error.code,
      ...(error.violations !== undefined ? { violations: error.violations } : {})
    });
    return;
  }
  next(error);
}

export function createOrdersRouter(
  pool: Pool,
  now: () => Date = () => new Date()
): Router {
  const router = Router();
  const auth = requireAuth(pool);

  router.post('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = placeOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid order payload',
          code: 'VALIDATION_ERROR',
          details: parsed.error.flatten()
        });
        return;
      }
      const order = await placeOrder(pool, req.auth!.userId, parsed.data, now);
      res.status(201).json({ order });
    } catch (error) {
      handleOrderError(error, res, next);
    }
  });

  router.get('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orders = await listUserOrders(pool, req.auth!.userId, now);
      res.status(200).json({ orders });
    } catch (error) {
      handleOrderError(error, res, next);
    }
  });

  router.get('/:orderId', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = orderIdSchema.safeParse(req.params.orderId);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid order id format', code: 'VALIDATION_ERROR' });
        return;
      }
      const order = await getUserOrder(pool, req.auth!.userId, idCheck.data, now);
      res.status(200).json({ order });
    } catch (error) {
      handleOrderError(error, res, next);
    }
  });

  router.post('/:orderId/cancel', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = orderIdSchema.safeParse(req.params.orderId);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid order id format', code: 'VALIDATION_ERROR' });
        return;
      }
      const order = await cancelUserOrder(pool, req.auth!.userId, idCheck.data, now);
      res.status(200).json({ order });
    } catch (error) {
      handleOrderError(error, res, next);
    }
  });

  return router;
}

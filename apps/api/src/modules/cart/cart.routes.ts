import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import {
  addCartItem,
  CartError,
  clearCart,
  getCart,
  removeCartItem,
  updateCartItemQuantity
} from './cart.service.js';
import { MAX_CART_ITEM_QUANTITY } from './cart.types.js';

const uuidSchema = z.string().uuid();

const addCartItemSchema = z.object({
  dish_id: z.string().regex(/^D[0-9]{4,}$/),
  quantity: z.number().int().min(1).max(MAX_CART_ITEM_QUANTITY)
});

const updateCartItemSchema = z.object({
  quantity: z.number().int().min(1).max(MAX_CART_ITEM_QUANTITY)
});

function handleCartError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof CartError) {
    res.status(error.statusCode).json({
      error: error.message,
      code: error.code,
      ...(error.violations !== undefined ? { violations: error.violations } : {})
    });
    return;
  }
  next(error);
}

export function createCartRouter(
  pool: Pool,
  now: () => Date = () => new Date()
): Router {
  const router = Router();
  const auth = requireAuth(pool);

  router.get('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cart = await getCart(pool, req.auth!.userId, now);
      res.status(200).json({ cart });
    } catch (error) {
      handleCartError(error, res, next);
    }
  });

  router.post('/items', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = addCartItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid cart item payload',
          code: 'VALIDATION_ERROR',
          details: parsed.error.flatten()
        });
        return;
      }

      const cart = await addCartItem(pool, req.auth!.userId, parsed.data, now);
      res.status(200).json({ cart });
    } catch (error) {
      handleCartError(error, res, next);
    }
  });

  router.patch('/items/:itemId', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = uuidSchema.safeParse(req.params.itemId);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid cart item id format', code: 'VALIDATION_ERROR' });
        return;
      }

      const parsed = updateCartItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid quantity payload',
          code: 'VALIDATION_ERROR',
          details: parsed.error.flatten()
        });
        return;
      }

      const cart = await updateCartItemQuantity(
        pool,
        req.auth!.userId,
        idCheck.data,
        parsed.data.quantity,
        now
      );
      res.status(200).json({ cart });
    } catch (error) {
      handleCartError(error, res, next);
    }
  });

  router.delete('/items/:itemId', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = uuidSchema.safeParse(req.params.itemId);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid cart item id format', code: 'VALIDATION_ERROR' });
        return;
      }

      const cart = await removeCartItem(pool, req.auth!.userId, idCheck.data, now);
      res.status(200).json({ cart });
    } catch (error) {
      handleCartError(error, res, next);
    }
  });

  router.delete('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cart = await clearCart(pool, req.auth!.userId, now);
      res.status(200).json({ cart });
    } catch (error) {
      handleCartError(error, res, next);
    }
  });

  return router;
}

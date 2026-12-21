import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { ALLOWED_ALLERGENS, DIET_TYPES, type Allergen } from '../catalog/catalog.types.js';
import { AuthError, login, logout, signup } from './auth.service.js';

const signupSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  full_name: z.string().trim().min(1).max(120),
  diet: z.enum(DIET_TYPES).optional(),
  allergens: z.array(z.enum(ALLOWED_ALLERGENS)).optional(),
  default_city: z.string().trim().min(1).max(80).nullable().optional(),
  default_budget_paise: z.number().int().positive().nullable().optional(),
  max_spice_level: z.number().int().min(0).max(5).optional()
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128)
});

export function createAuthRouter(pool: Pool): Router {
  const router = Router();

  router.post('/signup', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid signup payload', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const result = await signup(pool, {
        email: d.email,
        password: d.password,
        full_name: d.full_name,
        ...(d.diet !== undefined ? { diet: d.diet } : {}),
        ...(d.allergens !== undefined ? { allergens: d.allergens as readonly Allergen[] } : {}),
        ...(d.default_city !== undefined ? { default_city: d.default_city } : {}),
        ...(d.default_budget_paise !== undefined
          ? { default_budget_paise: d.default_budget_paise }
          : {}),
        ...(d.max_spice_level !== undefined ? { max_spice_level: d.max_spice_level } : {})
      });

      res.status(201).json(result);
    } catch (error) {
      if (error instanceof AuthError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.post('/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid login payload', details: parsed.error.flatten() });
        return;
      }

      const result = await login(pool, parsed.data);
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AuthError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.post(
    '/logout',
    requireAuth(pool),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        await logout(pool, req.auth!.tokenId);
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}

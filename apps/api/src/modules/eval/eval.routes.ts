import { timingSafeEqual } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { loadEnv } from '../../config/env.js';
import { AuthError } from '../auth/auth.service.js';
import { ALLOWED_ALLERGENS, DIET_TYPES, type Allergen } from '../catalog/catalog.types.js';
import { issueEvalToken } from './eval.service.js';

function secretMatches(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) {
    return false;
  }
  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return providedBuffer.length === expectedBuffer.length && timingSafeEqual(providedBuffer, expectedBuffer);
}

const evalTokenSchema = z.object({
  diet: z.enum(DIET_TYPES).optional(),
  allergens: z.array(z.enum(ALLOWED_ALLERGENS)).optional(),
  city: z.string().trim().min(1).max(80).nullable().optional(),
  budget_paise: z.number().int().positive().nullable().optional(),
  budget_inr: z.number().finite().positive().nullable().optional(),
  max_spice_level: z.number().int().min(0).max(5).optional(),
  ttl_seconds: z.number().int().min(60).max(86400).optional()
});

export function createEvalRouter(pool: Pool): Router {
  const router = Router();

  router.post('/token', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const env = loadEnv();
      if (env.NODE_ENV === 'production') {
        const providedSecret = req.header('x-eval-secret');
        if (!secretMatches(providedSecret, env.EVAL_API_SECRET)) {
          res.status(403).json({ error: 'Eval token endpoint is disabled in production' });
          return;
        }
      }

      const parsed = evalTokenSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid eval token payload', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const result = await issueEvalToken(pool, {
        ...(d.diet !== undefined ? { diet: d.diet } : {}),
        ...(d.allergens !== undefined ? { allergens: d.allergens as readonly Allergen[] } : {}),
        ...(d.city !== undefined ? { city: d.city } : {}),
        ...(d.budget_paise !== undefined ? { budget_paise: d.budget_paise } : {}),
        ...(d.budget_inr !== undefined ? { budget_inr: d.budget_inr } : {}),
        ...(d.max_spice_level !== undefined ? { max_spice_level: d.max_spice_level } : {}),
        ...(d.ttl_seconds !== undefined ? { ttl_seconds: d.ttl_seconds } : {})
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

  return router;
}

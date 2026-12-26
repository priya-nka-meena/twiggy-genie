import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { AuthError } from '../auth/auth.service.js';
import { ALLOWED_ALLERGENS, DIET_TYPES, type Allergen } from '../catalog/catalog.types.js';
import { getDeliveryLocation, getMyProfile, updateMyProfile } from './profile.service.js';

const updateProfileSchema = z.object({
  full_name: z.string().trim().min(1).max(120).optional(),
  diet: z.enum(DIET_TYPES).nullable().optional(),
  allergens: z.array(z.enum(ALLOWED_ALLERGENS)).nullable().optional(),
  default_city: z.string().trim().min(1).max(80).nullable().optional(),
  default_budget_paise: z.number().int().positive().nullable().optional(),
  max_spice_level: z.number().int().min(0).max(5).nullable().optional()
});

export function createProfileRouter(pool: Pool): Router {
  const router = Router();
  const auth = requireAuth(pool);

  router.get('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await getMyProfile(pool, req.auth!.userId);
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AuthError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.get('/delivery-location', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const location = await getDeliveryLocation(pool, req.auth!.userId);
      res.status(200).json({ location });
    } catch (error) {
      next(error);
    }
  });

  const handleUpdate = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid profile payload', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const result = await updateMyProfile(pool, req.auth!.userId, {
        ...(d.full_name !== undefined ? { full_name: d.full_name } : {}),
        ...(d.diet !== undefined ? { diet: d.diet } : {}),
        ...(d.allergens !== undefined
          ? { allergens: d.allergens === null ? null : (d.allergens as readonly Allergen[]) }
          : {}),
        ...(d.default_city !== undefined ? { default_city: d.default_city } : {}),
        ...(d.default_budget_paise !== undefined
          ? { default_budget_paise: d.default_budget_paise }
          : {}),
        ...(d.max_spice_level !== undefined ? { max_spice_level: d.max_spice_level } : {})
      });

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AuthError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      next(error);
    }
  };

  router.put('/', auth, handleUpdate);
  router.patch('/', auth, handleUpdate);

  return router;
}

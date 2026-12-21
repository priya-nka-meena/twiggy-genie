import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { getRestaurantById, listRestaurants, searchDishes } from './catalog.service.js';
import { ALLOWED_ALLERGENS, DIET_TYPES, type Allergen } from './catalog.types.js';

const restaurantQuerySchema = z.object({
  city: z.string().trim().min(1).optional(),
  cuisine: z.string().trim().min(1).optional(),
  is_open: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  price_band: z.coerce.number().int().min(1).max(4).optional(),
  q: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(120).optional(),
  offset: z.coerce.number().int().min(0).optional()
});

const allergenEnum = z.enum(ALLOWED_ALLERGENS);

const dishQuerySchema = z.object({
  restaurant_id: z.string().regex(/^R[0-9]{3,}$/).optional(),
  diet: z.enum(DIET_TYPES).optional(),
  exclude_allergens: z
    .string()
    .transform((val) =>
      val
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    )
    .pipe(z.array(allergenEnum))
    .optional(),
  max_price_paise: z.coerce.number().int().positive().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_prep_minutes: z.coerce.number().int().positive().optional(),
  q: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional()
});

export function createCatalogRouter(pool: Pool): Router {
  const router = Router();

  router.get('/restaurants', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = restaurantQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid query parameters', details: parsed.error.flatten() });
        return;
      }

      const q = parsed.data;
      const restaurants = await listRestaurants(pool, {
        ...(q.city !== undefined ? { city: q.city } : {}),
        ...(q.cuisine !== undefined ? { cuisine: q.cuisine } : {}),
        ...(q.is_open !== undefined ? { isOpen: q.is_open } : {}),
        ...(q.price_band !== undefined ? { priceBand: q.price_band } : {}),
        ...(q.q !== undefined ? { query: q.q } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.offset !== undefined ? { offset: q.offset } : {})
      });

      res.json({ restaurants, count: restaurants.length });
    } catch (error) {
      next(error);
    }
  });

  router.get('/restaurants/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawId = req.params.id;
      const id = typeof rawId === 'string' ? rawId : undefined;
      if (!id || !/^R[0-9]{3,}$/.test(id)) {
        res.status(400).json({ error: 'Invalid restaurant id format' });
        return;
      }

      const restaurant = await getRestaurantById(pool, id);
      if (!restaurant) {
        res.status(404).json({ error: 'Restaurant not found' });
        return;
      }

      res.json({ restaurant });
    } catch (error) {
      next(error);
    }
  });

  router.get('/restaurants/:id/menu', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawId = req.params.id;
      const id = typeof rawId === 'string' ? rawId : undefined;
      if (!id || !/^R[0-9]{3,}$/.test(id)) {
        res.status(400).json({ error: 'Invalid restaurant id format' });
        return;
      }

      const parsed = dishQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid query parameters', details: parsed.error.flatten() });
        return;
      }

      const restaurant = await getRestaurantById(pool, id);
      if (!restaurant) {
        res.status(404).json({ error: 'Restaurant not found' });
        return;
      }

      const q = parsed.data;
      const dishes = await searchDishes(pool, {
        restaurantId: id,
        ...(q.diet !== undefined ? { requestDiet: q.diet } : {}),
        ...(q.exclude_allergens !== undefined
          ? { requestAllergens: q.exclude_allergens as readonly Allergen[] }
          : {}),
        ...(q.max_price_paise !== undefined ? { maxPricePaise: q.max_price_paise } : {}),
        ...(q.min_spice !== undefined ? { minSpice: q.min_spice } : {}),
        ...(q.max_spice !== undefined ? { maxSpice: q.max_spice } : {}),
        ...(q.max_prep_minutes !== undefined ? { maxPrepMinutes: q.max_prep_minutes } : {}),
        ...(q.q !== undefined ? { query: q.q } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.offset !== undefined ? { offset: q.offset } : {})
      });

      res.json({ restaurant, dishes, count: dishes.length });
    } catch (error) {
      next(error);
    }
  });

  router.get('/dishes', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = dishQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid query parameters', details: parsed.error.flatten() });
        return;
      }

      const q = parsed.data;
      const dishes = await searchDishes(pool, {
        ...(q.restaurant_id !== undefined ? { restaurantId: q.restaurant_id } : {}),
        ...(q.diet !== undefined ? { requestDiet: q.diet } : {}),
        ...(q.exclude_allergens !== undefined
          ? { requestAllergens: q.exclude_allergens as readonly Allergen[] }
          : {}),
        ...(q.max_price_paise !== undefined ? { maxPricePaise: q.max_price_paise } : {}),
        ...(q.min_spice !== undefined ? { minSpice: q.min_spice } : {}),
        ...(q.max_spice !== undefined ? { maxSpice: q.max_spice } : {}),
        ...(q.max_prep_minutes !== undefined ? { maxPrepMinutes: q.max_prep_minutes } : {}),
        ...(q.q !== undefined ? { query: q.q } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.offset !== undefined ? { offset: q.offset } : {})
      });

      res.json({ dishes, count: dishes.length });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

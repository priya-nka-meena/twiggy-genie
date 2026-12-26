import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { optionalAuth } from '../../middleware/auth.middleware.js';
import {
  CatalogValidationError,
  getRestaurantById,
  getRestaurantMenu,
  searchDishes,
  searchRestaurants
} from './catalog.service.js';
import { ALLOWED_ALLERGENS, DIET_TYPES, type Allergen } from './catalog.types.js';

const allergenEnum = z.enum(ALLOWED_ALLERGENS);

const booleanQueryParam = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true');

const allergensCsvParam = z
  .string()
  .transform((val) =>
    val
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  )
  .pipe(z.array(allergenEnum));

const restaurantQuerySchema = z.object({
  city: z.string().trim().min(1).optional(),
  cuisine: z.string().trim().min(1).optional(),
  diet: z.enum(DIET_TYPES).optional(),
  veg_only: booleanQueryParam.optional(),
  jain_friendly: booleanQueryParam.optional(),
  allergens: allergensCsvParam.optional(),
  exclude_allergens: allergensCsvParam.optional(),
  min_rating: z.coerce.number().finite().min(0).max(5).optional(),
  max_price_paise: z.coerce.number().int().positive().optional(),
  max_price_inr: z.coerce.number().finite().positive().optional(),
  max_spice_level: z.coerce.number().int().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  is_open: booleanQueryParam.optional(),
  include_closed: booleanQueryParam.optional(),
  price_band: z.coerce.number().int().min(1).max(3).optional(),
  lat: z.coerce.number().finite().min(-90).max(90).optional(),
  lng: z.coerce.number().finite().min(-180).max(180).optional(),
  sort_by: z.enum(['rating', 'price', 'eta']).optional(),
  q: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(120).optional(),
  offset: z.coerce.number().int().min(0).optional()
});

const dishQuerySchema = z.object({
  restaurant_id: z.string().regex(/^R[0-9]{3,}$/).optional(),
  city: z.string().trim().min(1).optional(),
  diet: z.enum(DIET_TYPES).optional(),
  veg_only: booleanQueryParam.optional(),
  jain_friendly: booleanQueryParam.optional(),
  allergens: allergensCsvParam.optional(),
  exclude_allergens: allergensCsvParam.optional(),
  max_price_paise: z.coerce.number().int().positive().optional(),
  max_price_inr: z.coerce.number().finite().positive().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice_level: z.coerce.number().int().min(0).max(5).optional(),
  max_prep_minutes: z.coerce.number().int().positive().optional(),
  lat: z.coerce.number().finite().min(-90).max(90).optional(),
  lng: z.coerce.number().finite().min(-180).max(180).optional(),
  q: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional()
});

export function createCatalogRouter(pool: Pool): Router {
  const router = Router();
  const maybeAuth = optionalAuth(pool);

  router.get('/restaurants', maybeAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = restaurantQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid query parameters', details: parsed.error.flatten() });
        return;
      }

      const q = parsed.data;
      const combinedAllergens: Allergen[] = [
        ...(q.allergens ?? []),
        ...(q.exclude_allergens ?? [])
      ];

      const result = await searchRestaurants(pool, {
        ...(req.auth?.userId !== undefined ? { userId: req.auth.userId } : {}),
        ...(q.city !== undefined ? { city: q.city } : {}),
        ...(q.cuisine !== undefined ? { cuisine: q.cuisine } : {}),
        ...(q.diet !== undefined ? { diet: q.diet } : {}),
        ...(q.veg_only !== undefined ? { vegOnly: q.veg_only } : {}),
        ...(q.jain_friendly !== undefined ? { jainFriendly: q.jain_friendly } : {}),
        ...(combinedAllergens.length > 0 ? { allergens: combinedAllergens } : {}),
        ...(q.min_rating !== undefined ? { minRating: q.min_rating } : {}),
        ...(q.max_price_paise !== undefined ? { maxPricePaise: q.max_price_paise } : {}),
        ...(q.max_price_inr !== undefined ? { maxPriceInr: q.max_price_inr } : {}),
        ...(q.max_spice_level !== undefined ? { maxSpiceLevel: q.max_spice_level } : {}),
        ...(q.max_eta_minutes !== undefined ? { maxEtaMinutes: q.max_eta_minutes } : {}),
        ...(q.is_open !== undefined ? { isOpen: q.is_open } : {}),
        ...(q.include_closed !== undefined ? { includeClosed: q.include_closed } : {}),
        ...(q.price_band !== undefined ? { priceBand: q.price_band } : {}),
        ...(q.lat !== undefined ? { lat: q.lat } : {}),
        ...(q.lng !== undefined ? { lng: q.lng } : {}),
        ...(q.sort_by !== undefined ? { sortBy: q.sort_by } : {}),
        ...(q.q !== undefined ? { query: q.q } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.offset !== undefined ? { offset: q.offset } : {})
      });

      res.json({
        restaurants: result.restaurants,
        count: result.restaurants.length,
        location: result.location
      });
    } catch (error) {
      if (error instanceof CatalogValidationError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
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

  router.get(
    '/restaurants/:id/menu',
    maybeAuth,
    async (req: Request, res: Response, next: NextFunction) => {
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

        const q = parsed.data;
        const combinedAllergens: Allergen[] = [
          ...(q.allergens ?? []),
          ...(q.exclude_allergens ?? [])
        ];
        const maxSpice = q.max_spice_level ?? q.max_spice;

        const menu = await getRestaurantMenu(pool, id, {
          ...(req.auth?.userId !== undefined ? { userId: req.auth.userId } : {}),
          ...(q.city !== undefined ? { city: q.city } : {}),
          ...(q.diet !== undefined ? { requestDiet: q.diet } : {}),
          ...(q.veg_only !== undefined ? { vegOnly: q.veg_only } : {}),
          ...(q.jain_friendly !== undefined ? { jainFriendly: q.jain_friendly } : {}),
          ...(combinedAllergens.length > 0 ? { requestAllergens: combinedAllergens } : {}),
          ...(q.max_price_paise !== undefined ? { maxPricePaise: q.max_price_paise } : {}),
          ...(q.max_price_inr !== undefined ? { maxPriceInr: q.max_price_inr } : {}),
          ...(q.min_spice !== undefined ? { minSpice: q.min_spice } : {}),
          ...(maxSpice !== undefined ? { maxSpice } : {}),
          ...(q.max_prep_minutes !== undefined ? { maxPrepMinutes: q.max_prep_minutes } : {}),
          ...(q.lat !== undefined ? { lat: q.lat } : {}),
          ...(q.lng !== undefined ? { lng: q.lng } : {}),
          ...(q.q !== undefined ? { query: q.q } : {}),
          ...(q.limit !== undefined ? { limit: q.limit } : {}),
          ...(q.offset !== undefined ? { offset: q.offset } : {})
        });

        if (!menu) {
          res.status(404).json({ error: 'Restaurant not found' });
          return;
        }

        res.json({ restaurant: menu.restaurant, dishes: menu.dishes, count: menu.dishes.length });
      } catch (error) {
        if (error instanceof CatalogValidationError) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        next(error);
      }
    }
  );

  router.get('/dishes', maybeAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = dishQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid query parameters', details: parsed.error.flatten() });
        return;
      }

      const q = parsed.data;
      const combinedAllergens: Allergen[] = [
        ...(q.allergens ?? []),
        ...(q.exclude_allergens ?? [])
      ];
      const maxSpice = q.max_spice_level ?? q.max_spice;

      const dishes = await searchDishes(pool, {
        ...(req.auth?.userId !== undefined ? { userId: req.auth.userId } : {}),
        ...(q.restaurant_id !== undefined ? { restaurantId: q.restaurant_id } : {}),
        ...(q.diet !== undefined ? { requestDiet: q.diet } : {}),
        ...(q.veg_only !== undefined ? { vegOnly: q.veg_only } : {}),
        ...(q.jain_friendly !== undefined ? { jainFriendly: q.jain_friendly } : {}),
        ...(combinedAllergens.length > 0 ? { requestAllergens: combinedAllergens } : {}),
        ...(q.max_price_paise !== undefined ? { maxPricePaise: q.max_price_paise } : {}),
        ...(q.max_price_inr !== undefined ? { maxPriceInr: q.max_price_inr } : {}),
        ...(q.min_spice !== undefined ? { minSpice: q.min_spice } : {}),
        ...(maxSpice !== undefined ? { maxSpice } : {}),
        ...(q.max_prep_minutes !== undefined ? { maxPrepMinutes: q.max_prep_minutes } : {}),
        ...(q.q !== undefined ? { query: q.q } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.offset !== undefined ? { offset: q.offset } : {})
      });

      res.json({ dishes, count: dishes.length });
    } catch (error) {
      if (error instanceof CatalogValidationError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  return router;
}

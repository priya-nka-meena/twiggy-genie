import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { AuthError } from '../auth/auth.service.js';
import {
  createUserAddress,
  deleteUserAddress,
  getUserAddress,
  listUserAddresses,
  updateUserAddress
} from './addresses.service.js';
import { AddressGeocodingError, type AddressGeocoder } from './geocoding.js';

const uuidSchema = z.string().uuid();

const coordinateSchema = z.number().finite().min(-90).max(90);

const createAddressSchema = z.object({
  label: z.string().trim().min(1).max(60),
  address_line: z.string().trim().min(1).max(300),
  city: z.string().trim().min(1).max(80),
  lat: coordinateSchema.optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  is_default: z.boolean().optional()
});

const updateAddressSchema = createAddressSchema.partial();

const resolveAddressSchema = z.object({
  label: z.string().trim().min(1).max(60).optional(),
  address_line: z.string().trim().min(1).max(300),
  city: z.string().trim().min(1).max(80)
});

function sendGeocodingError(res: Response, error: unknown): boolean {
  if (error instanceof AddressGeocodingError) {
    res.status(error.statusCode).json({ error: error.message, code: error.code });
    return true;
  }
  return false;
}

function hasBothCoordinates(lat: number | undefined, lng: number | undefined): boolean {
  return lat !== undefined && lng !== undefined;
}

export function createAddressesRouter(pool: Pool, geocoder: AddressGeocoder): Router {
  const router = Router();
  const auth = requireAuth(pool);

  router.get('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const addresses = await listUserAddresses(pool, req.auth!.userId);
      res.status(200).json({ addresses, count: addresses.length });
    } catch (error) {
      next(error);
    }
  });

  router.post('/resolve', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = resolveAddressSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid address payload', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const geo = await geocoder.geocode({ address_line: d.address_line, city: d.city });
      res.status(200).json({
        address: {
          ...(d.label !== undefined ? { label: d.label } : {}),
          address_line: d.address_line,
          city: d.city,
          formatted_address: geo.formatted_address
        }
      });
    } catch (error) {
      if (!sendGeocodingError(res, error)) {
        next(error);
      }
    }
  });

  router.post('/', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createAddressSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid address payload', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const hasLat = d.lat !== undefined;
      const hasLng = d.lng !== undefined;
      if (hasLat !== hasLng) {
        res.status(400).json({ error: 'lat and lng must be provided together' });
        return;
      }

      let lat = d.lat;
      let lng = d.lng;
      if (!hasBothCoordinates(lat, lng)) {
        const geo = await geocoder.geocode({ address_line: d.address_line, city: d.city });
        lat = geo.lat;
        lng = geo.lng;
      }

      const address = await createUserAddress(pool, req.auth!.userId, {
        label: d.label,
        address_line: d.address_line,
        city: d.city,
        lat: lat!,
        lng: lng!,
        ...(d.is_default !== undefined ? { is_default: d.is_default } : {})
      });

      res.status(201).json({ address });
    } catch (error) {
      if (!sendGeocodingError(res, error)) {
        next(error);
      }
    }
  });

  router.get('/:id', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = uuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid address id format' });
        return;
      }

      const address = await getUserAddress(pool, req.auth!.userId, idCheck.data);
      res.status(200).json({ address });
    } catch (error) {
      if (error instanceof AuthError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.patch('/:id', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = uuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid address id format' });
        return;
      }

      const parsed = updateAddressSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid address payload', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const hasLat = d.lat !== undefined;
      const hasLng = d.lng !== undefined;
      if (hasLat !== hasLng) {
        res.status(400).json({ error: 'lat and lng must be provided together' });
        return;
      }

      const addressFieldsChanged = d.address_line !== undefined || d.city !== undefined;
      const coordsProvided = hasBothCoordinates(d.lat, d.lng);
      let lat = d.lat;
      let lng = d.lng;

      if (addressFieldsChanged && !coordsProvided) {
        const existing = await getUserAddress(pool, req.auth!.userId, idCheck.data);
        const geo = await geocoder.geocode({
          address_line: d.address_line ?? existing.address_line,
          city: d.city ?? existing.city
        });
        lat = geo.lat;
        lng = geo.lng;
      }

      const address = await updateUserAddress(pool, req.auth!.userId, idCheck.data, {
        ...(d.label !== undefined ? { label: d.label } : {}),
        ...(d.address_line !== undefined ? { address_line: d.address_line } : {}),
        ...(d.city !== undefined ? { city: d.city } : {}),
        ...(lat !== undefined ? { lat } : {}),
        ...(lng !== undefined ? { lng } : {}),
        ...(d.is_default !== undefined ? { is_default: d.is_default } : {})
      });

      res.status(200).json({ address });
    } catch (error) {
      if (sendGeocodingError(res, error)) {
        return;
      }
      if (error instanceof AuthError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.delete('/:id', auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idCheck = uuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: 'Invalid address id format' });
        return;
      }

      await deleteUserAddress(pool, req.auth!.userId, idCheck.data);
      res.status(204).send();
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

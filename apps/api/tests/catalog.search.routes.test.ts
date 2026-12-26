import type { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { buildAllergenSafetyNote, toDishDTO } from '../src/modules/catalog/catalog.service.js';

describe('catalog search & menu validation (unit/HTTP)', () => {
  const emptyPool = {
    query: async () => ({ rows: [] })
  } as unknown as Pool;

  it('rejects invalid query parameters on GET /api/restaurants', async () => {
    const app = createApp(emptyPool);

    expect((await request(app).get('/api/restaurants?min_rating=6')).status).toBe(400);
    expect((await request(app).get('/api/restaurants?sort_by=popularity')).status).toBe(400);
    expect((await request(app).get('/api/restaurants?allergens=sesame')).status).toBe(400);
    expect((await request(app).get('/api/restaurants?max_spice_level=6')).status).toBe(400);
    expect((await request(app).get('/api/restaurants?lat=12.97')).status).toBe(400);
    expect((await request(app).get('/api/restaurants?city=Kolkata')).status).toBe(400);
    expect((await request(app).get('/api/restaurants?max_eta_minutes=30')).status).toBe(400);
  });

  it('preserves distinction between unknown allergens, no listed allergens, and listed allergens', () => {
    const emptyAllergensDto = toDishDTO({
      id: 'D0001',
      restaurant_id: 'R001',
      name: 'Plain Dosa',
      veg_type: 'veg',
      jain_friendly: false,
      spice_level: 1,
      allergens: [],
      price_paise: 12000,
      prep_minutes: 10,
      rating: '4.5'
    });
    expect(emptyAllergensDto.allergen_safety_note).toContain('not a guarantee');

    const unknownAllergensNote = buildAllergenSafetyNote(null);
    expect(unknownAllergensNote).toContain('unknown');

    const peanutNote = buildAllergenSafetyNote(['peanut']);
    expect(peanutNote).toContain('peanut');
  });

  it('returns 400 for invalid restaurant ID and 404 for unknown restaurant ID on menu', async () => {
    const app = createApp(emptyPool);
    expect((await request(app).get('/api/restaurants/BAD/menu')).status).toBe(400);
    expect((await request(app).get('/api/restaurants/R999/menu')).status).toBe(404);
  });

  it('reports unresolved location for anonymous search without city or coordinates', async () => {
    const app = createApp(emptyPool);
    const res = await request(app).get('/api/restaurants');
    expect(res.status).toBe(200);
    expect(res.body.location).toEqual({ resolved: false });
  });

  it('requires a resolvable destination for ETA-based search', async () => {
    const app = createApp(emptyPool);
    const res = await request(app).get('/api/restaurants?max_eta_minutes=30');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/delivery city, saved address, or coordinates/i);
  });

  it('rejects unsupported requested cities with a clear error', async () => {
    const app = createApp(emptyPool);
    const res = await request(app).get('/api/restaurants?city=Kolkata');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Unsupported city 'Kolkata'/);
    expect(res.body.error).toMatch(/Bengaluru/);
  });
});

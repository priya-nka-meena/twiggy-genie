import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATA_DIR } from '../src/config/paths.js';
import { convertInrToPaiseStrict, validateCatalogDataset } from '../src/db/seed.js';

const baseRestaurants = JSON.parse(
  readFileSync(join(DATA_DIR, 'restaurants.json'), 'utf-8')
) as Array<Record<string, unknown>>;

const baseDishes = JSON.parse(
  readFileSync(join(DATA_DIR, 'dishes.json'), 'utf-8')
) as Array<Record<string, unknown>>;

function cloneFixtures(): {
  restaurants: Array<Record<string, unknown>>;
  dishes: Array<Record<string, unknown>>;
} {
  return {
    restaurants: baseRestaurants.map((r) => ({ ...r })),
    dishes: baseDishes.map((d) => ({
      ...d,
      allergens: Array.isArray(d.allergens) ? [...d.allergens] : d.allergens
    }))
  };
}

describe('dataset importer validation', () => {
  it('validates the official 120 restaurants and 3,000 dishes cleanly', () => {
    const { restaurants, dishes } = cloneFixtures();
    const result = validateCatalogDataset(restaurants, dishes);
    expect(result.restaurants).toHaveLength(120);
    expect(result.dishes).toHaveLength(3000);
  });

  it('rejects invalid restaurant row (including price_band outside 1..3)', () => {
    const { restaurants, dishes } = cloneFixtures();
    restaurants[0]!.price_band = 4;
    expect(() => validateCatalogDataset(restaurants, dishes)).toThrow();
  });

  it('rejects duplicate restaurant ID', () => {
    const { restaurants, dishes } = cloneFixtures();
    restaurants[1]!.id = restaurants[0]!.id;
    expect(() => validateCatalogDataset(restaurants, dishes)).toThrow(/Duplicate restaurant ID/);
  });

  it('rejects duplicate dish ID', () => {
    const { restaurants, dishes } = cloneFixtures();
    dishes[1]!.id = dishes[0]!.id;
    expect(() => validateCatalogDataset(restaurants, dishes)).toThrow(/Duplicate dish ID/);
  });

  it('rejects unknown restaurant reference on dish', () => {
    const { restaurants, dishes } = cloneFixtures();
    dishes[0]!.restaurant_id = 'R999';
    expect(() => validateCatalogDataset(restaurants, dishes)).toThrow(/unknown restaurant R999/);
  });

  it('preserves missing allergen field as null (unknown)', () => {
    const { restaurants, dishes } = cloneFixtures();
    delete dishes[0]!.allergens;
    const result = validateCatalogDataset(restaurants, dishes);
    expect(result.dishes[0]!.allergens).toBeNull();
  });

  it('preserves null allergen field as null (unknown)', () => {
    const { restaurants, dishes } = cloneFixtures();
    dishes[0]!.allergens = null;
    const result = validateCatalogDataset(restaurants, dishes);
    expect(result.dishes[0]!.allergens).toBeNull();
  });

  it('rejects unsupported allergen value', () => {
    const { restaurants, dishes } = cloneFixtures();
    dishes[0]!.allergens = ['sesame'];
    expect(() => validateCatalogDataset(restaurants, dishes)).toThrow(/unsupported allergen: sesame/);
  });

  it('rejects incorrect dish count per restaurant or total', () => {
    const { restaurants, dishes } = cloneFixtures();
    dishes.pop();
    expect(() => validateCatalogDataset(restaurants, dishes)).toThrow(/Expected 3000 unique dishes/);
  });

  it('rejects invalid price conversion and converts decimals without float rounding errors', () => {
    expect(convertInrToPaiseStrict(19.99)).toBe(1999);
    expect(() => convertInrToPaiseStrict(10.123)).toThrow(/at most 2 decimal places/);
    expect(() => convertInrToPaiseStrict(0)).toThrow();
    expect(() => convertInrToPaiseStrict(-50)).toThrow();

    const { restaurants, dishes } = cloneFixtures();
    dishes[0]!.price = 10.123;
    expect(() => validateCatalogDataset(restaurants, dishes)).toThrow(/at most 2 decimal places/);
  });
});

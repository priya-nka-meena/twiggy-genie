import { describe, expect, it } from 'vitest';
import { convertInrToPaiseStrict, validateCatalogDataset } from '../src/db/seed.js';
import { CITY_ALIASES, resolveCityCenter } from '../src/config/cityCenters.js';
import {
  paiseToInrDisplay,
  resolveEffectiveDiet,
  resolveExcludedAllergens
} from '../src/modules/catalog/catalog.service.js';

describe('catalog service rules & dataset validation', () => {
  it('never weakens profile diet restrictions with request diet', () => {
    expect(resolveEffectiveDiet('jain', 'nonveg')).toBe('jain');
    expect(resolveEffectiveDiet('jain', 'veg')).toBe('jain');
    expect(resolveEffectiveDiet('veg', 'nonveg')).toBe('veg');
    expect(resolveEffectiveDiet('eggetarian', 'nonveg')).toBe('eggetarian');
    expect(resolveEffectiveDiet('veg', 'jain')).toBe('jain');
    expect(resolveEffectiveDiet('nonveg', 'eggetarian')).toBe('eggetarian');
    expect(resolveEffectiveDiet(undefined, 'veg')).toBe('veg');
  });

  it('combines profile and request allergen exclusions', () => {
    expect(resolveExcludedAllergens(['peanut'], ['dairy', 'peanut'])).toEqual(['peanut', 'dairy']);
  });

  it('validates INR to integer paise strictly without silent rounding', () => {
    expect(convertInrToPaiseStrict(343)).toBe(34300);
    expect(convertInrToPaiseStrict(92)).toBe(9200);
    expect(() => convertInrToPaiseStrict(0)).toThrow();
    expect(() => convertInrToPaiseStrict(-10)).toThrow();
    expect(() => convertInrToPaiseStrict(Number.NaN)).toThrow();
    expect(() => convertInrToPaiseStrict(10.123)).toThrow();
  });

  it('formats paise to INR display value', () => {
    expect(paiseToInrDisplay(34300)).toBe(343);
    expect(paiseToInrDisplay(12550)).toBe(125.5);
  });

  it('rejects incomplete dataset counts before database insertion', () => {
    expect(() => validateCatalogDataset([], [])).toThrow(/Expected 120 unique restaurants/);
  });

  it('resolves city center for canonical city names', () => {
    expect(resolveCityCenter('Bengaluru')).toEqual({ lat: 12.9716, lng: 77.5946 });
    expect(resolveCityCenter('Mumbai')).toEqual({ lat: 19.076, lng: 72.8777 });
    expect(resolveCityCenter('Delhi')).toEqual({ lat: 28.6139, lng: 77.209 });
    expect(resolveCityCenter('Hyderabad')).toEqual({ lat: 17.385, lng: 78.4867 });
    expect(resolveCityCenter('Chennai')).toEqual({ lat: 13.0827, lng: 80.2707 });
    expect(resolveCityCenter('Pune')).toEqual({ lat: 18.5204, lng: 73.8567 });
  });

  it('resolves city center for Bangalore alias', () => {
    expect(resolveCityCenter('Bangalore')).toEqual({ lat: 12.9716, lng: 77.5946 });
    expect(resolveCityCenter('bangalore')).toEqual({ lat: 12.9716, lng: 77.5946 });
    expect(resolveCityCenter('BANGALORE')).toEqual({ lat: 12.9716, lng: 77.5946 });
  });

  it('returns null for unsupported cities', () => {
    expect(resolveCityCenter('Kolkata')).toBeNull();
    expect(resolveCityCenter('Unknown')).toBeNull();
  });

  it('city aliases mapping includes all supported cities', () => {
    expect(CITY_ALIASES['bangalore']).toBe('bengaluru');
    expect(CITY_ALIASES['bengaluru']).toBe('bengaluru');
    expect(CITY_ALIASES['mumbai']).toBe('mumbai');
    expect(CITY_ALIASES['delhi']).toBe('delhi');
    expect(CITY_ALIASES['hyderabad']).toBe('hyderabad');
    expect(CITY_ALIASES['chennai']).toBe('chennai');
    expect(CITY_ALIASES['pune']).toBe('pune');
  });
});

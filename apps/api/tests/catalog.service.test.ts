import { describe, expect, it } from 'vitest';
import { convertInrToPaiseStrict, validateCatalogDataset } from '../src/db/seed.js';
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
});

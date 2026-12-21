import type { Allergen, DietType } from '../catalog/catalog.types.js';

export type GuardrailViolationCode =
  | 'DIET_VIOLATION'
  | 'ALLERGEN_MATCH'
  | 'ALLERGEN_UNKNOWN'
  | 'ALLERGEN_MALFORMED'
  | 'SPICE_LIMIT_EXCEEDED'
  | 'SPICE_INVALID'
  | 'BUDGET_EXCEEDED'
  | 'HIGH_VALUE_ACKNOWLEDGEMENT_REQUIRED'
  | 'BUDGET_INVALID'
  | 'RESTAURANT_CLOSED'
  | 'OUTSIDE_OPEN_HOURS';

export interface GuardrailViolation {
  code: GuardrailViolationCode;
  field: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface EffectiveConstraints {
  diet?: DietType;
  excluded_allergens: Allergen[];
  max_spice_level?: number;
  max_budget_paise?: number;
}

export interface GuardrailResult {
  allowed: boolean;
  reasons: string[];
  violations: GuardrailViolation[];
  effective_constraints: EffectiveConstraints;
  warnings: string[];
}

export interface ProfileConstraintsInput {
  diet?: DietType;
  allergens?: readonly Allergen[];
  max_spice_level?: number;
  default_budget_paise?: number | null;
}

export interface RequestConstraintsInput {
  diet?: DietType;
  allergens?: readonly Allergen[];
  max_spice_level?: number;
  max_budget_paise?: number;
}

/**
 * Structural wrapper marking catalog text as untrusted data for downstream AI/agent layers.
 */
export interface UntrustedCatalogData<T> {
  untrusted: true;
  source: 'catalog';
  data: T;
}

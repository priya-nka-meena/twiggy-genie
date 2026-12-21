import { ALLOWED_ALLERGENS, type Allergen, type DietType } from '../catalog/catalog.types.js';
import type {
  EffectiveConstraints,
  ProfileConstraintsInput,
  RequestConstraintsInput
} from './guardrails.types.js';

/** ₹2,000.00 in integer paise. Amounts strictly above this require explicit acknowledgement. */
export const HIGH_VALUE_ORDER_THRESHOLD_PAISE = 200_000;

export const ALLOWED_ALLERGEN_SET = new Set<string>(ALLOWED_ALLERGENS);

const DIET_STRICTNESS: Record<DietType, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3
};

/**
 * Ensures individual request diet preferences can never weaken a user's saved profile diet.
 */
export function resolveEffectiveDiet(
  profileDiet?: DietType,
  requestDiet?: DietType
): DietType | undefined {
  if (profileDiet === undefined) {
    return requestDiet;
  }
  if (requestDiet === undefined) {
    return profileDiet;
  }
  return DIET_STRICTNESS[profileDiet] >= DIET_STRICTNESS[requestDiet]
    ? profileDiet
    : requestDiet;
}

/**
 * Combines saved profile allergens with request-specific allergens. Never removes saved restrictions.
 */
export function resolveExcludedAllergens(
  profileAllergens: readonly Allergen[] = [],
  requestAllergens: readonly Allergen[] = []
): Allergen[] {
  return Array.from(new Set<Allergen>([...profileAllergens, ...requestAllergens]));
}

/**
 * Request may lower max spice level, but cannot raise it above the saved profile limit.
 */
export function resolveEffectiveMaxSpice(
  profileMaxSpice?: number,
  requestMaxSpice?: number
): number | undefined {
  if (profileMaxSpice === undefined) {
    return requestMaxSpice;
  }
  if (requestMaxSpice === undefined) {
    return profileMaxSpice;
  }
  return Math.min(profileMaxSpice, requestMaxSpice);
}

/**
 * Request may lower the budget, but cannot silently raise the saved profile budget.
 */
export function resolveEffectiveMaxPricePaise(
  profileBudgetPaise?: number | null,
  requestMaxPricePaise?: number
): number | undefined {
  if (profileBudgetPaise === undefined || profileBudgetPaise === null) {
    return requestMaxPricePaise;
  }
  if (requestMaxPricePaise === undefined) {
    return profileBudgetPaise;
  }
  return Math.min(profileBudgetPaise, requestMaxPricePaise);
}

export function resolveEffectiveConstraints(
  profile: ProfileConstraintsInput = {},
  request: RequestConstraintsInput = {}
): EffectiveConstraints {
  const diet = resolveEffectiveDiet(profile.diet, request.diet);
  const excludedAllergens = resolveExcludedAllergens(
    profile.allergens ?? [],
    request.allergens ?? []
  );
  const maxSpice = resolveEffectiveMaxSpice(profile.max_spice_level, request.max_spice_level);
  const maxBudget = resolveEffectiveMaxPricePaise(
    profile.default_budget_paise,
    request.max_budget_paise
  );

  return {
    ...(diet !== undefined ? { diet } : {}),
    excluded_allergens: excludedAllergens,
    ...(maxSpice !== undefined ? { max_spice_level: maxSpice } : {}),
    ...(maxBudget !== undefined ? { max_budget_paise: maxBudget } : {})
  };
}

export function buildAllergenSafetyNote(allergens: readonly Allergen[] | null): string {
  if (allergens === null) {
    return 'Allergen information unknown (excluded when allergen restrictions are active)';
  }
  if (allergens.length === 0) {
    return 'No listed allergens (not a guarantee of allergen-free preparation)';
  }
  return `Contains listed allergens: ${allergens.join(', ')}`;
}

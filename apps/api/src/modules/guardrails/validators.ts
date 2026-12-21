import type { Allergen, DietType } from '../catalog/catalog.types.js';
import { isWithinOpenHours } from '../catalog/openHours.js';
import {
  ALLOWED_ALLERGEN_SET,
  HIGH_VALUE_ORDER_THRESHOLD_PAISE,
  resolveEffectiveConstraints
} from './constraints.js';
import type {
  EffectiveConstraints,
  GuardrailResult,
  GuardrailViolation,
  ProfileConstraintsInput,
  RequestConstraintsInput,
  UntrustedCatalogData
} from './guardrails.types.js';

export function validateDishDiet(
  dish: { veg_type: string; jain_friendly: boolean },
  effectiveDiet?: DietType
): GuardrailViolation[] {
  if (effectiveDiet === undefined || effectiveDiet === 'nonveg') {
    return [];
  }

  if (effectiveDiet === 'jain') {
    if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
      return [
        {
          code: 'DIET_VIOLATION',
          field: 'diet',
          message: 'Dish is not Jain-friendly vegetarian',
          details: { required_diet: 'jain', veg_type: dish.veg_type, jain_friendly: dish.jain_friendly }
        }
      ];
    }
    return [];
  }

  if (effectiveDiet === 'veg') {
    if (dish.veg_type !== 'veg') {
      return [
        {
          code: 'DIET_VIOLATION',
          field: 'diet',
          message: `Vegetarian profile prohibits ${dish.veg_type} dishes`,
          details: { required_diet: 'veg', veg_type: dish.veg_type }
        }
      ];
    }
    return [];
  }

  if (effectiveDiet === 'eggetarian') {
    if (dish.veg_type !== 'veg' && dish.veg_type !== 'egg') {
      return [
        {
          code: 'DIET_VIOLATION',
          field: 'diet',
          message: `Eggetarian profile prohibits ${dish.veg_type} dishes`,
          details: { required_diet: 'eggetarian', veg_type: dish.veg_type }
        }
      ];
    }
  }

  return [];
}

export function validateDishAllergens(
  rawAllergens: unknown,
  excludedAllergens: readonly Allergen[]
): { violations: GuardrailViolation[]; warnings: string[] } {
  const warnings: string[] = [];

  if (rawAllergens === null || rawAllergens === undefined) {
    if (excludedAllergens.length > 0) {
      return {
        violations: [
          {
            code: 'ALLERGEN_UNKNOWN',
            field: 'allergens',
            message: 'Dish allergen information is unknown and cannot be verified safe for allergic users'
          }
        ],
        warnings
      };
    }
    warnings.push('Allergen information is unknown.');
    return { violations: [], warnings };
  }

  if (!Array.isArray(rawAllergens)) {
    return {
      violations: [
        {
          code: 'ALLERGEN_MALFORMED',
          field: 'allergens',
          message: 'Dish allergen metadata is malformed (expected array)'
        }
      ],
      warnings
    };
  }

  const invalidItems: unknown[] = [];
  const validAllergens: Allergen[] = [];
  for (const item of rawAllergens) {
    if (typeof item !== 'string' || !ALLOWED_ALLERGEN_SET.has(item)) {
      invalidItems.push(item);
    } else {
      validAllergens.push(item as Allergen);
    }
  }

  if (invalidItems.length > 0) {
    return {
      violations: [
        {
          code: 'ALLERGEN_MALFORMED',
          field: 'allergens',
          message: 'Dish contains unsupported or malformed allergen metadata',
          details: { invalid_items: invalidItems }
        }
      ],
      warnings
    };
  }

  if (validAllergens.length === 0) {
    warnings.push(
      'No allergens are listed for this dish; this does not guarantee allergen-free preparation or absence of cross-contamination.'
    );
    return { violations: [], warnings };
  }

  if (excludedAllergens.length > 0) {
    const excludedSet = new Set<Allergen>(excludedAllergens);
    const matched = validAllergens.filter((a) => excludedSet.has(a));
    if (matched.length > 0) {
      return {
        violations: [
          {
            code: 'ALLERGEN_MATCH',
            field: 'allergens',
            message: `Dish contains prohibited allergen(s): ${matched.join(', ')}`,
            details: { matched_allergens: matched }
          }
        ],
        warnings
      };
    }
  }

  return { violations: [], warnings };
}

export function validateDishSpice(
  spiceLevel: unknown,
  maxSpiceLevel?: number
): GuardrailViolation[] {
  if (
    typeof spiceLevel !== 'number' ||
    !Number.isInteger(spiceLevel) ||
    spiceLevel < 0 ||
    spiceLevel > 5
  ) {
    return [
      {
        code: 'SPICE_INVALID',
        field: 'spice_level',
        message: 'Dish spice_level is missing or outside the valid 0-5 range',
        details: { spice_level: spiceLevel }
      }
    ];
  }

  if (maxSpiceLevel !== undefined) {
    if (!Number.isInteger(maxSpiceLevel) || maxSpiceLevel < 0 || maxSpiceLevel > 5) {
      return [
        {
          code: 'SPICE_INVALID',
          field: 'max_spice_level',
          message: 'Configured max_spice_level must be an integer between 0 and 5',
          details: { max_spice_level: maxSpiceLevel }
        }
      ];
    }
    if (spiceLevel > maxSpiceLevel) {
      return [
        {
          code: 'SPICE_LIMIT_EXCEEDED',
          field: 'spice_level',
          message: `Dish spice level ${spiceLevel} exceeds allowed maximum of ${maxSpiceLevel}`,
          details: { spice_level: spiceLevel, max_spice_level: maxSpiceLevel }
        }
      ];
    }
  }

  return [];
}

export interface OrderTotalsInput {
  itemsSubtotalPaise: number;
  deliveryFeePaise?: number;
  taxPaise?: number;
  otherChargesPaise?: number;
}

export interface OrderTotalsPaise {
  items_subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  other_charges_paise: number;
  total_paise: number;
}

function assertNonNegativeSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer in paise`);
  }
  return value;
}

export function calculateOrderTotalsPaise(input: OrderTotalsInput): OrderTotalsPaise {
  const itemsSubtotal = assertNonNegativeSafeInteger(input.itemsSubtotalPaise, 'itemsSubtotalPaise');
  const deliveryFee = assertNonNegativeSafeInteger(input.deliveryFeePaise ?? 0, 'deliveryFeePaise');
  const tax = assertNonNegativeSafeInteger(input.taxPaise ?? 0, 'taxPaise');
  const otherCharges = assertNonNegativeSafeInteger(
    input.otherChargesPaise ?? 0,
    'otherChargesPaise'
  );
  const total = itemsSubtotal + deliveryFee + tax + otherCharges;
  if (!Number.isSafeInteger(total)) {
    throw new Error('Order total exceeds safe integer paise range');
  }

  return {
    items_subtotal_paise: itemsSubtotal,
    delivery_fee_paise: deliveryFee,
    tax_paise: tax,
    other_charges_paise: otherCharges,
    total_paise: total
  };
}

export function validateBudgetPaise(
  totalPaise: number,
  options: {
    maxBudgetPaise?: number;
    highValueAcknowledged?: boolean;
  } = {}
): GuardrailViolation[] {
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 0) {
    return [
      {
        code: 'BUDGET_INVALID',
        field: 'total_paise',
        message: 'Monetary total must be a non-negative integer in paise',
        details: { total_paise: totalPaise }
      }
    ];
  }

  const violations: GuardrailViolation[] = [];

  if (options.maxBudgetPaise !== undefined && totalPaise > options.maxBudgetPaise) {
    violations.push({
      code: 'BUDGET_EXCEEDED',
      field: 'total_paise',
      message: `Total ${totalPaise} paise exceeds budget limit of ${options.maxBudgetPaise} paise`,
      details: { total_paise: totalPaise, max_budget_paise: options.maxBudgetPaise }
    });
  }

  if (
    totalPaise > HIGH_VALUE_ORDER_THRESHOLD_PAISE &&
    options.highValueAcknowledged !== true
  ) {
    violations.push({
      code: 'HIGH_VALUE_ACKNOWLEDGEMENT_REQUIRED',
      field: 'total_paise',
      message: `Orders above ₹2,000 (${HIGH_VALUE_ORDER_THRESHOLD_PAISE} paise) require explicit user acknowledgement`,
      details: {
        total_paise: totalPaise,
        threshold_paise: HIGH_VALUE_ORDER_THRESHOLD_PAISE
      }
    });
  }

  return violations;
}

export function validateRestaurantOrderEligibility(
  restaurant: { is_open: boolean; open_hours: string },
  now: Date = new Date()
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];

  if (!restaurant.is_open) {
    violations.push({
      code: 'RESTAURANT_CLOSED',
      field: 'is_open',
      message: 'Restaurant is currently marked closed and cannot accept orders'
    });
  }

  if (!isWithinOpenHours(restaurant.open_hours, now)) {
    violations.push({
      code: 'OUTSIDE_OPEN_HOURS',
      field: 'open_hours',
      message: `Restaurant is outside its opening hours (${restaurant.open_hours} IST)`,
      details: { open_hours: restaurant.open_hours }
    });
  }

  return violations;
}

export interface EvaluateDishInput {
  dish: {
    veg_type: string;
    jain_friendly: boolean;
    spice_level: unknown;
    allergens: unknown;
    price_paise?: number;
    name?: string;
  };
  restaurant?: {
    is_open: boolean;
    open_hours: string;
    description?: string;
  };
  profile?: ProfileConstraintsInput;
  request?: RequestConstraintsInput;
  highValueAcknowledged?: boolean;
  now?: Date;
}

/**
 * Deterministic guardrail evaluation for a dish (and optionally its restaurant).
 * Catalog text fields (restaurant.description, dish.name) are never interpreted as instructions.
 */
export function evaluateDishGuardrails(input: EvaluateDishInput): GuardrailResult {
  const effectiveConstraints: EffectiveConstraints = resolveEffectiveConstraints(
    input.profile,
    input.request
  );

  const violations: GuardrailViolation[] = [];
  const warnings: string[] = [];

  if (input.restaurant !== undefined) {
    violations.push(...validateRestaurantOrderEligibility(input.restaurant, input.now));
  }

  violations.push(...validateDishDiet(input.dish, effectiveConstraints.diet));

  const allergenOutcome = validateDishAllergens(
    input.dish.allergens,
    effectiveConstraints.excluded_allergens
  );
  violations.push(...allergenOutcome.violations);
  warnings.push(...allergenOutcome.warnings);

  violations.push(
    ...validateDishSpice(input.dish.spice_level, effectiveConstraints.max_spice_level)
  );

  if (input.dish.price_paise !== undefined) {
    violations.push(
      ...validateBudgetPaise(input.dish.price_paise, {
        ...(effectiveConstraints.max_budget_paise !== undefined
          ? { maxBudgetPaise: effectiveConstraints.max_budget_paise }
          : {}),
        ...(input.highValueAcknowledged !== undefined
          ? { highValueAcknowledged: input.highValueAcknowledged }
          : {})
      })
    );
  }

  return {
    allowed: violations.length === 0,
    reasons: violations.map((v) => v.message),
    violations,
    effective_constraints: effectiveConstraints,
    warnings
  };
}

/**
 * Marks catalog data as untrusted so future AI/agent prompts keep it strictly
 * separated from trusted system instructions and safety constraints.
 */
export function wrapUntrustedCatalogData<T>(data: T): UntrustedCatalogData<T> {
  return {
    untrusted: true,
    source: 'catalog',
    data
  };
}

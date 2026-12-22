import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../db/pool.js';
import { findUserProfileByUserId, type UserProfileRow } from '../auth/auth.repo.js';
import { lockCartByUserId, findCartItemsWithDishes, findRestaurantRowById, type CartRow, type CartItemWithDishRow } from '../cart/cart.repo.js';
import type { CartItemDTO } from '../cart/cart.types.js';
import { paiseToInrDisplay, toRestaurantDTO } from '../catalog/catalog.service.js';
import type { RestaurantRow } from '../catalog/catalog.types.js';
import {
  buildAllergenSafetyNote,
  evaluateDishGuardrails,
  validateBudgetPaise,
  HIGH_VALUE_ORDER_THRESHOLD_PAISE,
  type GuardrailViolation
} from '../guardrails/index.js';
import { calculateCheckoutTotalsPaise } from './pricing.js';
import { insertCheckoutPreview, type CheckoutPreviewRow } from './checkout.repo.js';
import { CHECKOUT_PREVIEW_TTL_MINUTES, type CheckoutPreviewDTO } from './checkout.types.js';

export class CheckoutError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly violations?: GuardrailViolation[]
  ) {
    super(message);
    this.name = 'CheckoutError';
  }
}

type NowInput = Date | (() => Date) | undefined;

function resolveNow(now: NowInput): Date {
  if (typeof now === 'function') {
    return now();
  }
  return now ?? new Date();
}

function toCartItemDTO(item: CartItemWithDishRow): CartItemDTO {
  const lineTotalPaise = item.price_paise * item.quantity;
  return {
    id: item.id,
    dish_id: item.dish_id,
    dish_name: item.dish_name,
    quantity: item.quantity,
    unit_price_paise: item.price_paise,
    unit_price_inr: paiseToInrDisplay(item.price_paise),
    line_total_paise: lineTotalPaise,
    line_total_inr: paiseToInrDisplay(lineTotalPaise),
    veg_type: item.veg_type,
    jain_friendly: item.jain_friendly,
    spice_level: item.spice_level,
    allergens: item.allergens,
    allergen_safety_note: buildAllergenSafetyNote(item.allergens)
  };
}

export interface CheckoutCartEvaluation {
  profile: UserProfileRow | null;
  violations: GuardrailViolation[];
  subtotalPaise: number;
}

export async function evaluateCheckoutCart(
  client: PoolClient,
  userId: string,
  cart: CartRow,
  items: CartItemWithDishRow[],
  restaurantRow: RestaurantRow,
  now: Date
): Promise<CheckoutCartEvaluation> {
  const profile = await findUserProfileByUserId(client, userId);
  const profileConstraints = profile
    ? {
        diet: profile.diet,
        allergens: profile.allergens,
        max_spice_level: profile.max_spice_level,
        default_budget_paise: profile.default_budget_paise
      }
    : {};

  const violations: GuardrailViolation[] = [];
  for (const item of items) {
    const itemEval = evaluateDishGuardrails({
      dish: {
        name: item.dish_name,
        veg_type: item.veg_type,
        jain_friendly: item.jain_friendly,
        spice_level: item.spice_level,
        allergens: item.allergens
      },
      restaurant: {
        is_open: restaurantRow.is_open,
        open_hours: restaurantRow.open_hours,
        description: restaurantRow.description
      },
      profile: profileConstraints,
      now
    });
    if (!itemEval.allowed) {
      violations.push(...itemEval.violations);
    }
  }

  const subtotalPaise = items.reduce((sum, item) => sum + item.price_paise * item.quantity, 0);
  return { profile, violations, subtotalPaise };
}

function assertNoCheckoutViolations(violations: GuardrailViolation[]): void {
  if (violations.length > 0) {
    throw new CheckoutError(
      422,
      'GUARDRAIL_VIOLATION',
      violations.map((v) => v.message).join('; '),
      violations
    );
  }
}

function buildPreviewDTO(
  preview: CheckoutPreviewRow,
  items: CartItemWithDishRow[],
  restaurantRow: RestaurantRow,
  now: Date
): CheckoutPreviewDTO {
  const itemDtos = items.map(toCartItemDTO);
  const itemCount = itemDtos.reduce((sum, item) => sum + item.quantity, 0);
  return {
    id: preview.id,
    cart_id: preview.cart_id,
    cart_version: preview.cart_version,
    restaurant: toRestaurantDTO(restaurantRow, now),
    items: itemDtos,
    item_count: itemCount,
    subtotal_paise: preview.subtotal_paise,
    subtotal_inr: paiseToInrDisplay(preview.subtotal_paise),
    delivery_fee_paise: preview.delivery_fee_paise,
    delivery_fee_inr: paiseToInrDisplay(preview.delivery_fee_paise),
    tax_paise: preview.tax_paise,
    tax_inr: paiseToInrDisplay(preview.tax_paise),
    other_charges_paise: preview.other_charges_paise,
    other_charges_inr: paiseToInrDisplay(preview.other_charges_paise),
    total_paise: preview.total_paise,
    total_inr: paiseToInrDisplay(preview.total_paise),
    expires_at: preview.expires_at.toISOString(),
    high_value_acknowledgement_required: preview.total_paise > HIGH_VALUE_ORDER_THRESHOLD_PAISE,
    created_at: preview.created_at.toISOString()
  };
}

export async function createCheckoutPreview(
  pool: Pool,
  userId: string,
  now: NowInput = () => new Date()
): Promise<CheckoutPreviewDTO> {
  return withTransaction(pool, async (client) => {
    const effectiveNow = resolveNow(now);
    const cart = await lockCartByUserId(client, userId);
    if (!cart) {
      throw new CheckoutError(422, 'EMPTY_CART', 'Cannot create checkout preview for an empty cart');
    }

    const items = await findCartItemsWithDishes(client, cart.id);
    if (items.length === 0) {
      throw new CheckoutError(422, 'EMPTY_CART', 'Cannot create checkout preview for an empty cart');
    }

    const restaurantRow =
      cart.restaurant_id !== null ? await findRestaurantRowById(client, cart.restaurant_id) : null;
    if (!restaurantRow) {
      throw new CheckoutError(404, 'RESTAURANT_NOT_FOUND', 'Cart restaurant not found');
    }

    const evaluation = await evaluateCheckoutCart(
      client,
      userId,
      cart,
      items,
      restaurantRow,
      effectiveNow
    );
    assertNoCheckoutViolations(evaluation.violations);

    const totals = calculateCheckoutTotalsPaise(evaluation.subtotalPaise);
    const budgetViolations = validateBudgetPaise(totals.total_paise, {
      ...(evaluation.profile?.default_budget_paise !== null &&
      evaluation.profile?.default_budget_paise !== undefined
        ? { maxBudgetPaise: evaluation.profile.default_budget_paise }
        : {}),
      highValueAcknowledged: true
    });
    assertNoCheckoutViolations(budgetViolations);

    const expiresAt = new Date(effectiveNow.getTime() + CHECKOUT_PREVIEW_TTL_MINUTES * 60_000);
    const preview = await insertCheckoutPreview(client, {
      userId,
      cartId: cart.id,
      cartVersion: cart.version,
      restaurantId: restaurantRow.id,
      subtotalPaise: totals.items_subtotal_paise,
      deliveryFeePaise: totals.delivery_fee_paise,
      taxPaise: totals.tax_paise,
      otherChargesPaise: totals.other_charges_paise,
      totalPaise: totals.total_paise,
      expiresAt,
      createdAt: effectiveNow
    });

    return buildPreviewDTO(preview, items, restaurantRow, effectiveNow);
  });
}

import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../db/pool.js';
import { findUserProfileByUserId } from '../auth/auth.repo.js';
import { paiseToInrDisplay, toRestaurantDTO } from '../catalog/catalog.service.js';
import {
  buildAllergenSafetyNote,
  evaluateDishGuardrails,
  validateBudgetPaise,
  type GuardrailViolation
} from '../guardrails/index.js';
import { calculateCheckoutTotalsPaise } from '../checkout/pricing.js';
import {
  deleteAllCartItems,
  deleteCartItemById,
  ensureAndLockCart,
  findCartByUserId,
  findCartItemsWithDishes,
  findDishWithRestaurant,
  findOrCreateCartReadOnly,
  findRestaurantRowById,
  updateCartItemQuantityById,
  updateCartRestaurantAndBumpVersion,
  upsertCartItemQuantity,
  type CartItemWithDishRow,
  type CartRow
} from './cart.repo.js';
import { MAX_CART_ITEM_QUANTITY, type CartDTO, type CartItemDTO } from './cart.types.js';

export class CartError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly violations?: GuardrailViolation[]
  ) {
    super(message);
    this.name = 'CartError';
  }
}

type NowInput = Date | (() => Date) | undefined;

function resolveNow(now: NowInput): Date {
  if (typeof now === 'function') {
    return now();
  }
  return now ?? new Date();
}

function buildCartDTO(
  cart: CartRow,
  items: CartItemWithDishRow[],
  restaurantRow: Awaited<ReturnType<typeof findRestaurantRowById>>,
  now: Date
): CartDTO {
  const itemDtos: CartItemDTO[] = items.map((item) => {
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
  });

  const subtotalPaise = itemDtos.reduce((sum, item) => sum + item.line_total_paise, 0);
  const itemCount = itemDtos.reduce((sum, item) => sum + item.quantity, 0);

  const safetyNotes: string[] = [];
  if (itemDtos.some((i) => i.allergens !== null && i.allergens.length === 0)) {
    safetyNotes.push(
      'One or more items have no listed allergens; this does not guarantee allergen-free preparation or absence of cross-contamination.'
    );
  }
  if (itemDtos.some((i) => i.allergens === null)) {
    safetyNotes.push('One or more items have unknown allergen information.');
  }

  return {
    id: cart.id,
    version: cart.version,
    restaurant: restaurantRow ? toRestaurantDTO(restaurantRow, now) : null,
    items: itemDtos,
    item_count: itemCount,
    subtotal_paise: subtotalPaise,
    subtotal_inr: paiseToInrDisplay(subtotalPaise),
    delivery_fee_paise: null,
    tax_paise: null,
    grand_total_paise: null,
    pricing_note:
      'Delivery fee and taxes are not invented at cart stage; subtotal_paise reflects item prices only.',
    safety_notes: safetyNotes,
    updated_at: cart.updated_at.toISOString()
  };
}

async function loadCartDTOInTx(
  client: PoolClient,
  cart: CartRow,
  now: Date
): Promise<CartDTO> {
  const items = await findCartItemsWithDishes(client, cart.id);
  const restaurantRow =
    cart.restaurant_id !== null ? await findRestaurantRowById(client, cart.restaurant_id) : null;
  return buildCartDTO(cart, items, restaurantRow, now);
}

function assertValidQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_CART_ITEM_QUANTITY) {
    throw new CartError(
      400,
      'INVALID_QUANTITY',
      `Quantity must be an integer between 1 and ${MAX_CART_ITEM_QUANTITY}`
    );
  }
}

function enforcedCartBudgetViolations(violations: GuardrailViolation[]): GuardrailViolation[] {
  return violations.filter((violation) => violation.code !== 'HIGH_VALUE_ACKNOWLEDGEMENT_REQUIRED');
}

export async function getCart(
  pool: Pool,
  userId: string,
  now: NowInput = () => new Date()
): Promise<CartDTO> {
  await findOrCreateCartReadOnly(pool, userId);

  return withTransaction(
    pool,
    async (client) => {
      const cart = await findCartByUserId(client, userId);
      if (!cart) {
        throw new Error('Cart not found after ensure');
      }
      const items = await findCartItemsWithDishes(client, cart.id);
      const restaurantRow =
        cart.restaurant_id !== null ? await findRestaurantRowById(client, cart.restaurant_id) : null;
      return buildCartDTO(cart, items, restaurantRow, resolveNow(now));
    },
    { isolationLevel: 'REPEATABLE READ', readOnly: true }
  );
}

export async function addCartItem(
  pool: Pool,
  userId: string,
  input: { dish_id: string; quantity: number },
  now: NowInput = () => new Date()
): Promise<CartDTO> {
  assertValidQuantity(input.quantity);

  return withTransaction(pool, async (client) => {
    const cart = await ensureAndLockCart(client, userId);
    const effectiveNow = resolveNow(now);
    const dishWithRest = await findDishWithRestaurant(client, input.dish_id);
    if (!dishWithRest) {
      throw new CartError(404, 'DISH_NOT_FOUND', `Dish ${input.dish_id} not found`);
    }

    const existingItems = await findCartItemsWithDishes(client, cart.id);
    if (
      cart.restaurant_id !== null &&
      existingItems.length > 0 &&
      cart.restaurant_id !== dishWithRest.restaurant_id
    ) {
      throw new CartError(
        409,
        'DIFFERENT_RESTAURANT',
        'Cart already contains items from another restaurant. Clear the cart before adding from a new restaurant.'
      );
    }

    const existingItem = existingItems.find((i) => i.dish_id === input.dish_id);
    const nextQuantity = existingItem ? existingItem.quantity + input.quantity : input.quantity;
    if (nextQuantity > MAX_CART_ITEM_QUANTITY) {
      throw new CartError(
        400,
        'INVALID_QUANTITY',
        `Combined quantity for dish ${input.dish_id} cannot exceed ${MAX_CART_ITEM_QUANTITY}`
      );
    }

    const profile = await findUserProfileByUserId(client, userId);
    const profileConstraints = profile
      ? {
          ...(profile.diet != null ? { diet: profile.diet } : {}),
          allergens: profile.allergens ?? [],
          ...(profile.max_spice_level != null ? { max_spice_level: profile.max_spice_level } : {}),
          default_budget_paise: profile.default_budget_paise
        }
      : {};

    await upsertCartItemQuantity(client, cart.id, input.dish_id, nextQuantity);
    const resultingItems = await findCartItemsWithDishes(client, cart.id);
    const restaurantForValidation = {
      is_open: dishWithRest.is_open,
      open_hours: dishWithRest.open_hours,
      description: dishWithRest.restaurant_description
    };

    let updatedSubtotalPaise = 0;
    for (const item of resultingItems) {
      const itemEval = evaluateDishGuardrails({
        dish: {
          name: item.dish_name,
          veg_type: item.veg_type,
          jain_friendly: item.jain_friendly,
          spice_level: item.spice_level,
          allergens: item.allergens
        },
        restaurant: restaurantForValidation,
        profile: profileConstraints,
        now: effectiveNow
      });

      if (!itemEval.allowed) {
        throw new CartError(
          422,
          'GUARDRAIL_VIOLATION',
          `Item '${item.dish_name}' violates current constraints: ${itemEval.reasons.join('; ')}`,
          itemEval.violations
        );
      }
      updatedSubtotalPaise += item.price_paise * item.quantity;
    }

    const totals = calculateCheckoutTotalsPaise(updatedSubtotalPaise);
    const budgetViolations = validateBudgetPaise(totals.total_paise, {
      ...(profile?.default_budget_paise !== null && profile?.default_budget_paise !== undefined
        ? { maxBudgetPaise: profile.default_budget_paise }
        : {}),
      highValueAcknowledged: false
    });

    const enforcedViolations = enforcedCartBudgetViolations(budgetViolations);
    if (enforcedViolations.length > 0) {
      throw new CartError(
        422,
        'GUARDRAIL_VIOLATION',
        enforcedViolations.map((v) => v.message).join('; '),
        enforcedViolations
      );
    }

    const updatedCart = await updateCartRestaurantAndBumpVersion(
      client,
      cart.id,
      dishWithRest.restaurant_id
    );

    return loadCartDTOInTx(client, updatedCart, effectiveNow);
  });
}

export async function updateCartItemQuantity(
  pool: Pool,
  userId: string,
  itemId: string,
  quantity: number,
  now: NowInput = () => new Date()
): Promise<CartDTO> {
  assertValidQuantity(quantity);

  return withTransaction(pool, async (client) => {
    const cart = await ensureAndLockCart(client, userId);
    const effectiveNow = resolveNow(now);
    const existingItems = await findCartItemsWithDishes(client, cart.id);
    const targetItem = existingItems.find((i) => i.id === itemId);

    if (!targetItem) {
      throw new CartError(404, 'CART_ITEM_NOT_FOUND', 'Cart item not found');
    }

    const restaurantRow =
      cart.restaurant_id !== null
        ? await findRestaurantRowById(client, cart.restaurant_id)
        : null;
    if (!restaurantRow) {
      throw new CartError(404, 'RESTAURANT_NOT_FOUND', 'Cart restaurant not found');
    }

    const profile = await findUserProfileByUserId(client, userId);
    const profileConstraints = profile
      ? {
          ...(profile.diet != null ? { diet: profile.diet } : {}),
          allergens: profile.allergens ?? [],
          ...(profile.max_spice_level != null ? { max_spice_level: profile.max_spice_level } : {}),
          default_budget_paise: profile.default_budget_paise
        }
      : {};

    // Revalidate ALL cart items against current user profile and catalog state
    let updatedSubtotalPaise = 0;
    for (const item of existingItems) {
      const effectiveQty = item.id === itemId ? quantity : item.quantity;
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
        now: effectiveNow
      });

      if (!itemEval.allowed) {
        throw new CartError(
          422,
          'GUARDRAIL_VIOLATION',
          `Item '${item.dish_name}' violates current constraints: ${itemEval.reasons.join('; ')}`,
          itemEval.violations
        );
      }
      updatedSubtotalPaise += item.price_paise * effectiveQty;
    }

    const totals = calculateCheckoutTotalsPaise(updatedSubtotalPaise);
    const budgetViolations = validateBudgetPaise(totals.total_paise, {
      ...(profile?.default_budget_paise !== null && profile?.default_budget_paise !== undefined
        ? { maxBudgetPaise: profile.default_budget_paise }
        : {}),
      highValueAcknowledged: false
    });

    const enforcedViolations = enforcedCartBudgetViolations(budgetViolations);
    if (enforcedViolations.length > 0) {
      throw new CartError(
        422,
        'GUARDRAIL_VIOLATION',
        enforcedViolations.map((v) => v.message).join('; '),
        enforcedViolations
      );
    }

    await updateCartItemQuantityById(client, itemId, cart.id, quantity);
    const updatedCart = await updateCartRestaurantAndBumpVersion(
      client,
      cart.id,
      cart.restaurant_id
    );

    return loadCartDTOInTx(client, updatedCart, effectiveNow);
  });
}

export async function removeCartItem(
  pool: Pool,
  userId: string,
  itemId: string,
  now: NowInput = () => new Date()
): Promise<CartDTO> {
  return withTransaction(pool, async (client) => {
    const cart = await ensureAndLockCart(client, userId);
    const effectiveNow = resolveNow(now);
    const deleted = await deleteCartItemById(client, itemId, cart.id);

    if (!deleted) {
      throw new CartError(404, 'CART_ITEM_NOT_FOUND', 'Cart item not found');
    }

    const remaining = await findCartItemsWithDishes(client, cart.id);
    const nextRestaurantId = remaining.length === 0 ? null : cart.restaurant_id;
    const updatedCart = await updateCartRestaurantAndBumpVersion(
      client,
      cart.id,
      nextRestaurantId
    );

    return loadCartDTOInTx(client, updatedCart, effectiveNow);
  });
}

export async function clearCart(
  pool: Pool,
  userId: string,
  now: NowInput = () => new Date()
): Promise<CartDTO> {
  return withTransaction(pool, async (client) => {
    const cart = await ensureAndLockCart(client, userId);
    const effectiveNow = resolveNow(now);
    const deletedCount = await deleteAllCartItems(client, cart.id);

    const updatedCart =
      deletedCount > 0 || cart.restaurant_id !== null
        ? await updateCartRestaurantAndBumpVersion(client, cart.id, null)
        : cart;

    return loadCartDTOInTx(client, updatedCart, effectiveNow);
  });
}

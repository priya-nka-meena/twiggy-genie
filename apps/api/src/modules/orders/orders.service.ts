import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../db/pool.js';
import type { Coordinates } from '../../config/cityCenters.js';
import { listAddressesByUserId } from '../addresses/addresses.repo.js';
import { findRestaurantRowById, deleteAllCartItems, lockCartByUserId, findCartItemsWithDishes, updateCartRestaurantAndBumpVersion, type CartItemWithDishRow } from '../cart/cart.repo.js';
import { calculateDeliveryEta } from '../catalog/geo.js';
import { resolveDeliveryLocation } from '../catalog/location.js';
import { paiseToInrDisplay, toRestaurantDTO } from '../catalog/catalog.service.js';
import type { RestaurantRow } from '../catalog/catalog.types.js';
import { evaluateCheckoutCart } from '../checkout/checkout.service.js';
import {
  lockCheckoutPreviewById,
  lockOrderApprovalById,
  markCheckoutPreviewUsed,
  markOrderApprovalUsed
} from '../checkout/checkout.repo.js';
import { calculateCheckoutTotalsPaise } from '../checkout/pricing.js';
import { HIGH_VALUE_ORDER_THRESHOLD_PAISE, validateBudgetPaise, type GuardrailViolation } from '../guardrails/index.js';
import {
  cancelOrderIfPlaced,
  findOrderById,
  findOrderItemsByOrderId,
  insertOrder,
  insertOrderItems,
  listOrdersByUserId,
  lockOrderByIdAndUserId,
  type OrderItemRow,
  type OrderRow
} from './orders.repo.js';
import type { OrderDTO, OrderItemDTO } from './orders.types.js';
import { deriveOrderStatus } from './orderStatus.js';

export class OrderError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly violations?: GuardrailViolation[]
  ) {
    super(message);
    this.name = 'OrderError';
  }
}

type NowInput = Date | (() => Date) | undefined;

function resolveNow(now: NowInput): Date {
  if (typeof now === 'function') {
    return now();
  }
  return now ?? new Date();
}

function toOrderItemDTO(item: OrderItemRow): OrderItemDTO {
  const lineTotalPaise = item.unit_price_paise * item.quantity;
  return {
    id: item.id,
    dish_id: item.dish_id,
    dish_name: item.dish_name,
    quantity: item.quantity,
    unit_price_paise: item.unit_price_paise,
    unit_price_inr: paiseToInrDisplay(item.unit_price_paise),
    line_total_paise: lineTotalPaise,
    line_total_inr: paiseToInrDisplay(lineTotalPaise)
  };
}

function buildOrderDTO(
  order: OrderRow,
  items: OrderItemRow[],
  restaurantRow: RestaurantRow | null,
  now: Date
): OrderDTO {
  const itemDtos = items.map(toOrderItemDTO);
  const itemCount = itemDtos.reduce((sum, item) => sum + item.quantity, 0);
  return {
    id: order.id,
    preview_id: order.preview_id,
    status: deriveOrderStatus(order, now),
    restaurant: restaurantRow ? toRestaurantDTO(restaurantRow, now) : null,
    items: itemDtos,
    item_count: itemCount,
    subtotal_paise: order.subtotal_paise,
    subtotal_inr: paiseToInrDisplay(order.subtotal_paise),
    delivery_fee_paise: order.delivery_fee_paise,
    delivery_fee_inr: paiseToInrDisplay(order.delivery_fee_paise),
    tax_paise: order.tax_paise,
    tax_inr: paiseToInrDisplay(order.tax_paise),
    other_charges_paise: order.other_charges_paise,
    other_charges_inr: paiseToInrDisplay(order.other_charges_paise),
    total_paise: order.total_paise,
    total_inr: paiseToInrDisplay(order.total_paise),
    prep_minutes: order.prep_minutes,
    travel_minutes: order.travel_minutes,
    eta_minutes: order.eta_minutes,
    cancelled_at: order.cancelled_at ? order.cancelled_at.toISOString() : null,
    created_at: order.created_at.toISOString(),
    updated_at: order.updated_at.toISOString()
  };
}

async function loadOrderDTO(
  db: Pool | PoolClient,
  order: OrderRow,
  now: Date
): Promise<OrderDTO> {
  const [items, restaurantRow] = await Promise.all([
    findOrderItemsByOrderId(db, order.id),
    findRestaurantRowById(db, order.restaurant_id)
  ]);
  return buildOrderDTO(order, items, restaurantRow, now);
}

function assertNoOrderViolations(violations: GuardrailViolation[]): void {
  if (violations.length > 0) {
    throw new OrderError(
      422,
      'GUARDRAIL_VIOLATION',
      violations.map((v) => v.message).join('; '),
      violations
    );
  }
}

async function resolveOrderDestinationCoordinates(
  client: PoolClient,
  userId: string,
  profile: { default_city: string | null } | null
): Promise<Coordinates> {
  const addresses = await listAddressesByUserId(client, userId);
  const address = addresses.find((a) => a.is_default);

  const location = resolveDeliveryLocation({
    ...(profile?.default_city ? { profileCity: profile.default_city } : {}),
    ...(address
      ? { defaultAddress: { lat: address.lat, lng: address.lng, city: address.city } }
      : {}),
    requireCoordinates: true
  });

  if (location.coordinates === undefined) {
    throw new OrderError(
      400,
      'LOCATION_REQUIRED',
      'A delivery address or supported profile city is required to place this order'
    );
  }
  return location.coordinates;
}

function computeOrderTiming(
  items: CartItemWithDishRow[],
  restaurantRow: RestaurantRow,
  destinationCoords: Coordinates
): { prepMinutes: number; travelMinutes: number; etaMinutes: number } {
  const prepMinutes = items.reduce((max, item) => Math.max(max, item.prep_minutes), 0);
  const eta = calculateDeliveryEta(
    prepMinutes,
    { lat: restaurantRow.lat, lng: restaurantRow.lng },
    destinationCoords
  );
  return {
    prepMinutes,
    travelMinutes: eta.travel_minutes,
    etaMinutes: eta.eta_minutes
  };
}

export async function placeOrder(
  pool: Pool,
  userId: string,
  input: { preview_id: string; approval_id: string; confirm: true; high_value_acknowledged?: boolean | undefined },
  now: NowInput = () => new Date()
): Promise<OrderDTO> {
  if (input.confirm !== true) {
    throw new OrderError(400, 'CONFIRMATION_REQUIRED', 'Explicit order confirmation is required');
  }

  return withTransaction(pool, async (client) => {
    const effectiveNow = resolveNow(now);
    const preview = await lockCheckoutPreviewById(client, input.preview_id);
    if (!preview || preview.user_id !== userId) {
      throw new OrderError(404, 'PREVIEW_NOT_FOUND', 'Checkout preview not found');
    }
    if (preview.used_at !== null) {
      throw new OrderError(409, 'PREVIEW_ALREADY_USED', 'Checkout preview has already been used');
    }
    if (preview.expires_at.getTime() <= effectiveNow.getTime()) {
      throw new OrderError(409, 'PREVIEW_EXPIRED', 'Checkout preview has expired');
    }

    const cart = await lockCartByUserId(client, userId);
    if (!cart || cart.id !== preview.cart_id) {
      throw new OrderError(409, 'PREVIEW_STALE', 'Cart changed after checkout preview was created');
    }
    if (cart.version !== preview.cart_version || cart.restaurant_id !== preview.restaurant_id) {
      throw new OrderError(409, 'PREVIEW_STALE', 'Cart changed after checkout preview was created');
    }

    const approval = await lockOrderApprovalById(client, input.approval_id);
    if (!approval || approval.user_id !== userId) {
      throw new OrderError(404, 'APPROVAL_NOT_FOUND', 'Order approval not found');
    }
    if (
      approval.preview_id !== preview.id ||
      approval.cart_id !== preview.cart_id ||
      approval.cart_version !== preview.cart_version ||
      approval.total_paise !== preview.total_paise
    ) {
      throw new OrderError(409, 'APPROVAL_MISMATCH', 'Order approval does not match this checkout preview');
    }
    if (approval.used_at !== null) {
      throw new OrderError(409, 'APPROVAL_ALREADY_USED', 'Order approval has already been used');
    }
    if (approval.expires_at.getTime() <= effectiveNow.getTime()) {
      throw new OrderError(409, 'APPROVAL_EXPIRED', 'Order approval has expired');
    }

    const items = await findCartItemsWithDishes(client, cart.id);
    if (items.length === 0) {
      throw new OrderError(422, 'EMPTY_CART', 'Cannot place an order for an empty cart');
    }

    const restaurantRow = await findRestaurantRowById(client, preview.restaurant_id);
    if (!restaurantRow) {
      throw new OrderError(404, 'RESTAURANT_NOT_FOUND', 'Order restaurant not found');
    }

    const evaluation = await evaluateCheckoutCart(
      client,
      userId,
      cart,
      items,
      restaurantRow,
      effectiveNow
    );
    assertNoOrderViolations(evaluation.violations);

    const totals = calculateCheckoutTotalsPaise(evaluation.subtotalPaise);
    const totalsChanged =
      totals.items_subtotal_paise !== preview.subtotal_paise ||
      totals.delivery_fee_paise !== preview.delivery_fee_paise ||
      totals.tax_paise !== preview.tax_paise ||
      totals.other_charges_paise !== preview.other_charges_paise ||
      totals.total_paise !== preview.total_paise;
    if (totalsChanged) {
      throw new OrderError(
        409,
        'PREVIEW_STALE',
        'Prices or charges changed after checkout preview was created'
      );
    }

    if (totals.total_paise > HIGH_VALUE_ORDER_THRESHOLD_PAISE && input.high_value_acknowledged !== true) {
      throw new OrderError(
        422,
        'HIGH_VALUE_ACKNOWLEDGEMENT_REQUIRED',
        'Explicit acknowledgement is required for orders above ₹2,000'
      );
    }

    const budgetViolations = validateBudgetPaise(totals.total_paise, {
      ...(evaluation.profile?.default_budget_paise !== null &&
      evaluation.profile?.default_budget_paise !== undefined
        ? { maxBudgetPaise: evaluation.profile.default_budget_paise }
        : {}),
      highValueAcknowledged: input.high_value_acknowledged === true
    });
    assertNoOrderViolations(budgetViolations);

    const destinationCoords = await resolveOrderDestinationCoordinates(
      client,
      userId,
      evaluation.profile
    );
    const timing = computeOrderTiming(items, restaurantRow, destinationCoords);

    const approvalUsed = await markOrderApprovalUsed(client, approval.id, effectiveNow);
    if (!approvalUsed) {
      throw new OrderError(409, 'APPROVAL_ALREADY_USED', 'Order approval has already been used');
    }

    const order = await insertOrder(client, {
      userId,
      previewId: preview.id,
      restaurantId: preview.restaurant_id,
      subtotalPaise: totals.items_subtotal_paise,
      deliveryFeePaise: totals.delivery_fee_paise,
      taxPaise: totals.tax_paise,
      otherChargesPaise: totals.other_charges_paise,
      totalPaise: totals.total_paise,
      prepMinutes: timing.prepMinutes,
      travelMinutes: timing.travelMinutes,
      etaMinutes: timing.etaMinutes,
      createdAt: effectiveNow
    });

    await insertOrderItems(
      client,
      order.id,
      items.map((item) => ({
        dishId: item.dish_id,
        dishName: item.dish_name,
        quantity: item.quantity,
        unitPricePaise: item.price_paise
      }))
    );

    const markedUsed = await markCheckoutPreviewUsed(client, preview.id);
    if (!markedUsed) {
      throw new OrderError(409, 'PREVIEW_ALREADY_USED', 'Checkout preview has already been used');
    }

    await deleteAllCartItems(client, cart.id);
    await updateCartRestaurantAndBumpVersion(client, cart.id, null);

    return loadOrderDTO(client, order, effectiveNow);
  });
}

export async function listUserOrders(pool: Pool, userId: string, now: NowInput = () => new Date()): Promise<OrderDTO[]> {
  const effectiveNow = resolveNow(now);
  const orders = await listOrdersByUserId(pool, userId);
  return Promise.all(orders.map((order) => loadOrderDTO(pool, order, effectiveNow)));
}

export async function getUserOrder(
  pool: Pool,
  userId: string,
  orderId: string,
  now: NowInput = () => new Date()
): Promise<OrderDTO> {
  const effectiveNow = resolveNow(now);
  const order = await findOrderById(pool, orderId);
  if (!order || order.user_id !== userId) {
    throw new OrderError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }
  return loadOrderDTO(pool, order, effectiveNow);
}

export async function cancelUserOrder(
  pool: Pool,
  userId: string,
  orderId: string,
  now: NowInput = () => new Date()
): Promise<OrderDTO> {
  return withTransaction(pool, async (client) => {
    const effectiveNow = resolveNow(now);
    const order = await lockOrderByIdAndUserId(client, orderId, userId);
    if (!order) {
      throw new OrderError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }
    const derivedStatus = deriveOrderStatus(order, effectiveNow);
    if (derivedStatus === 'delivered' || derivedStatus === 'cancelled') {
      throw new OrderError(
        409,
        'ORDER_NOT_CANCELLABLE',
        `Order cannot be cancelled from status '${derivedStatus}'`
      );
    }

    const cancelled = await cancelOrderIfPlaced(client, orderId, effectiveNow);
    if (!cancelled) {
      throw new OrderError(409, 'ORDER_NOT_CANCELLABLE', 'Order cannot be cancelled');
    }

    return loadOrderDTO(client, cancelled, effectiveNow);
  });
}

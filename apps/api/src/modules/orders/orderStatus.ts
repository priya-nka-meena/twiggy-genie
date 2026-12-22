import type { StoredOrderStatus, OrderStatus } from './orders.types.js';

/**
 * Centralized simulator timing.
 *
 * PLACED is a short pre-preparation state. Once it elapses, the stored
 * prep/travel/eta snapshot drives PREPARING -> OUT_FOR_DELIVERY -> DELIVERED.
 * The ETA clock starts after the placed-status delay, so eta_minutes remains
 * prep_minutes + travel_minutes and matches the existing ETA helper.
 */
export const ORDER_PLACED_STATUS_MINUTES = 2;

export interface OrderTimingFields {
  status: StoredOrderStatus;
  created_at: Date | string;
  cancelled_at: Date | string | null;
  prep_minutes: number | null;
  travel_minutes: number | null;
  eta_minutes: number | null;
}

function toTime(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function isNonNegativeInteger(value: number | null): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function deriveOrderStatus(order: OrderTimingFields, now: Date): OrderStatus {
  if (order.status === 'cancelled' || order.cancelled_at !== null) {
    return 'cancelled';
  }
  if (order.status === 'delivered') {
    return 'delivered';
  }

  const createdAtMs = toTime(order.created_at);
  const nowMs = now.getTime();
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(nowMs) || nowMs < createdAtMs) {
    return 'placed';
  }

  const prep = order.prep_minutes;
  const travel = order.travel_minutes;
  const eta = order.eta_minutes;
  if (
    !isNonNegativeInteger(prep) ||
    !isNonNegativeInteger(travel) ||
    !isNonNegativeInteger(eta) ||
    eta !== prep + travel
  ) {
    return 'placed';
  }

  const elapsedMinutes = (nowMs - createdAtMs) / 60_000;
  const preparingStartsAt = ORDER_PLACED_STATUS_MINUTES;
  const outForDeliveryStartsAt = ORDER_PLACED_STATUS_MINUTES + prep;
  const deliveredAt = ORDER_PLACED_STATUS_MINUTES + eta;

  if (elapsedMinutes >= deliveredAt) {
    return 'delivered';
  }
  if (elapsedMinutes >= outForDeliveryStartsAt) {
    return 'out_for_delivery';
  }
  if (elapsedMinutes >= preparingStartsAt) {
    return 'preparing';
  }
  return 'placed';
}

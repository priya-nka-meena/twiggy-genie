import { describe, expect, it } from 'vitest';
import { deriveOrderStatus, ORDER_PLACED_STATUS_MINUTES } from '../src/modules/orders/orderStatus.js';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

function minutesLater(minutes: number): Date {
  return new Date(CREATED_AT.getTime() + minutes * 60_000);
}

describe('deriveOrderStatus missing ETA safety', () => {
  it('never advances to delivered when ETA timing is missing', () => {
    const order = {
      status: 'placed' as const,
      created_at: CREATED_AT,
      cancelled_at: null,
      prep_minutes: null,
      travel_minutes: null,
      eta_minutes: null
    };
    expect(deriveOrderStatus(order, minutesLater(ORDER_PLACED_STATUS_MINUTES + 500))).toBe('placed');
  });

  it('never advances when ETA does not equal prep plus travel', () => {
    const order = {
      status: 'placed' as const,
      created_at: CREATED_AT,
      cancelled_at: null,
      prep_minutes: 10,
      travel_minutes: 20,
      eta_minutes: 5
    };
    expect(deriveOrderStatus(order, minutesLater(ORDER_PLACED_STATUS_MINUTES + 500))).toBe('placed');
  });

  it('delivers only after the full ETA has elapsed', () => {
    const order = {
      status: 'placed' as const,
      created_at: CREATED_AT,
      cancelled_at: null,
      prep_minutes: 10,
      travel_minutes: 20,
      eta_minutes: 30
    };
    expect(deriveOrderStatus(order, minutesLater(ORDER_PLACED_STATUS_MINUTES + 29))).toBe(
      'out_for_delivery'
    );
    expect(deriveOrderStatus(order, minutesLater(ORDER_PLACED_STATUS_MINUTES + 30))).toBe('delivered');
  });
});

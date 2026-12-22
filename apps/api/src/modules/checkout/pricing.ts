import { calculateOrderTotalsPaise, type OrderTotalsPaise } from '../guardrails/index.js';

export const CHECKOUT_DELIVERY_FEE_PAISE = 4000;
export const CHECKOUT_TAX_RATE_BPS = 500;
export const CHECKOUT_OTHER_CHARGES_PAISE = 0;

export function calculateCheckoutTaxPaise(itemsSubtotalPaise: number): number {
  if (!Number.isSafeInteger(itemsSubtotalPaise) || itemsSubtotalPaise < 0) {
    throw new Error('itemsSubtotalPaise must be a non-negative safe integer in paise');
  }
  return Math.floor((itemsSubtotalPaise * CHECKOUT_TAX_RATE_BPS + 5000) / 10000);
}

export function calculateCheckoutTotalsPaise(itemsSubtotalPaise: number): OrderTotalsPaise {
  return calculateOrderTotalsPaise({
    itemsSubtotalPaise,
    deliveryFeePaise: CHECKOUT_DELIVERY_FEE_PAISE,
    taxPaise: calculateCheckoutTaxPaise(itemsSubtotalPaise),
    otherChargesPaise: CHECKOUT_OTHER_CHARGES_PAISE
  });
}

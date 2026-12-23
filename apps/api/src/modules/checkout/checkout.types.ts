import type { CartItemDTO } from '../cart/cart.types.js';
import type { RestaurantDTO } from '../catalog/catalog.types.js';

export const CHECKOUT_PREVIEW_TTL_MINUTES = 10;
export const ORDER_APPROVAL_TTL_MINUTES = 5;

export interface OrderApprovalDTO {
  id: string;
  preview_id: string;
  expires_at: string;
}

export interface CheckoutPreviewDTO {
  id: string;
  cart_id: string;
  cart_version: number;
  restaurant: RestaurantDTO | null;
  items: CartItemDTO[];
  item_count: number;
  subtotal_paise: number;
  subtotal_inr: number;
  delivery_fee_paise: number;
  delivery_fee_inr: number;
  tax_paise: number;
  tax_inr: number;
  other_charges_paise: number;
  other_charges_inr: number;
  total_paise: number;
  total_inr: number;
  expires_at: string;
  high_value_acknowledgement_required: boolean;
  created_at: string;
}

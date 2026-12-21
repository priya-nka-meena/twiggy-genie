import type { Allergen, RestaurantDTO, VegType } from '../catalog/catalog.types.js';

export const MAX_CART_ITEM_QUANTITY = 20;

export interface CartItemDTO {
  id: string;
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price_paise: number;
  unit_price_inr: number;
  line_total_paise: number;
  line_total_inr: number;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[] | null;
  allergen_safety_note: string;
}

export interface CartDTO {
  id: string;
  version: number;
  restaurant: RestaurantDTO | null;
  items: CartItemDTO[];
  item_count: number;
  subtotal_paise: number;
  subtotal_inr: number;
  delivery_fee_paise: null;
  tax_paise: null;
  grand_total_paise: null;
  pricing_note: string;
  safety_notes: string[];
  updated_at: string;
}

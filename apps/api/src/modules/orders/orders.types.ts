import type { RestaurantDTO } from '../catalog/catalog.types.js';

export type OrderStatus = 'placed' | 'cancelled' | 'delivered';

export interface OrderItemDTO {
  id: string;
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price_paise: number;
  unit_price_inr: number;
  line_total_paise: number;
  line_total_inr: number;
}

export interface OrderDTO {
  id: string;
  preview_id: string;
  status: OrderStatus;
  restaurant: RestaurantDTO | null;
  items: OrderItemDTO[];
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
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

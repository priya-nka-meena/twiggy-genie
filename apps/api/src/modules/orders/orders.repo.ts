import type { Pool, PoolClient } from 'pg';
import type { StoredOrderStatus } from './orders.types.js';

type Queryable = Pool | PoolClient;

export interface OrderRow {
  id: string;
  user_id: string;
  preview_id: string;
  restaurant_id: string;
  status: StoredOrderStatus;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  other_charges_paise: number;
  total_paise: number;
  prep_minutes: number | null;
  travel_minutes: number | null;
  eta_minutes: number | null;
  cancelled_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface OrderItemRow {
  id: string;
  order_id: string;
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price_paise: number;
  created_at: Date;
}

export async function insertOrder(
  client: PoolClient,
  input: {
    userId: string;
    previewId: string;
    restaurantId: string;
    subtotalPaise: number;
    deliveryFeePaise: number;
    taxPaise: number;
    otherChargesPaise: number;
    totalPaise: number;
    prepMinutes: number;
    travelMinutes: number;
    etaMinutes: number;
    createdAt: Date;
  }
): Promise<OrderRow> {
  const result = await client.query<OrderRow>(
    `
    INSERT INTO orders (
      user_id, preview_id, restaurant_id, status,
      subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
      prep_minutes, travel_minutes, eta_minutes,
      created_at, updated_at
    ) VALUES ($1, $2, $3, 'placed', $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
    RETURNING id, user_id, preview_id, restaurant_id, status,
              subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
              prep_minutes, travel_minutes, eta_minutes,
              cancelled_at, created_at, updated_at
    `,
    [
      input.userId,
      input.previewId,
      input.restaurantId,
      input.subtotalPaise,
      input.deliveryFeePaise,
      input.taxPaise,
      input.otherChargesPaise,
      input.totalPaise,
      input.prepMinutes,
      input.travelMinutes,
      input.etaMinutes,
      input.createdAt
    ]
  );
  return result.rows[0]!;
}

export async function insertOrderItems(
  client: PoolClient,
  orderId: string,
  items: Array<{ dishId: string; dishName: string; quantity: number; unitPricePaise: number }>
): Promise<OrderItemRow[]> {
  const inserted: OrderItemRow[] = [];
  for (const item of items) {
    const result = await client.query<OrderItemRow>(
      `
      INSERT INTO order_items (order_id, dish_id, dish_name, quantity, unit_price_paise)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id, order_id, dish_id, dish_name, quantity, unit_price_paise, created_at
      `,
      [orderId, item.dishId, item.dishName, item.quantity, item.unitPricePaise]
    );
    inserted.push(result.rows[0]!);
  }
  return inserted;
}

export async function findOrderById(db: Queryable, orderId: string): Promise<OrderRow | null> {
  const result = await db.query<OrderRow>(
    `
    SELECT id, user_id, preview_id, restaurant_id, status,
           subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
           prep_minutes, travel_minutes, eta_minutes,
           cancelled_at, created_at, updated_at
    FROM orders
    WHERE id = $1
    `,
    [orderId]
  );
  return result.rows[0] ?? null;
}

export async function listOrdersByUserId(db: Queryable, userId: string): Promise<OrderRow[]> {
  const result = await db.query<OrderRow>(
    `
    SELECT id, user_id, preview_id, restaurant_id, status,
           subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
           prep_minutes, travel_minutes, eta_minutes,
           cancelled_at, created_at, updated_at
    FROM orders
    WHERE user_id = $1
    ORDER BY created_at DESC, id DESC
    `,
    [userId]
  );
  return result.rows;
}

export async function findOrderItemsByOrderId(
  db: Queryable,
  orderId: string
): Promise<OrderItemRow[]> {
  const result = await db.query<OrderItemRow>(
    `
    SELECT id, order_id, dish_id, dish_name, quantity, unit_price_paise, created_at
    FROM order_items
    WHERE order_id = $1
    ORDER BY created_at ASC, id ASC
    `,
    [orderId]
  );
  return result.rows;
}

export async function lockOrderByIdAndUserId(
  client: PoolClient,
  orderId: string,
  userId: string
): Promise<OrderRow | null> {
  const result = await client.query<OrderRow>(
    `
    SELECT id, user_id, preview_id, restaurant_id, status,
           subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
           prep_minutes, travel_minutes, eta_minutes,
           cancelled_at, created_at, updated_at
    FROM orders
    WHERE id = $1 AND user_id = $2
    FOR UPDATE
    `,
    [orderId, userId]
  );
  return result.rows[0] ?? null;
}

export async function cancelOrderIfPlaced(
  client: PoolClient,
  orderId: string,
  cancelledAt: Date
): Promise<OrderRow | null> {
  const result = await client.query<OrderRow>(
    `
    UPDATE orders
    SET status = 'cancelled', cancelled_at = $2, updated_at = $2
    WHERE id = $1 AND status = 'placed'
    RETURNING id, user_id, preview_id, restaurant_id, status,
              subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
              prep_minutes, travel_minutes, eta_minutes,
              cancelled_at, created_at, updated_at
    `,
    [orderId, cancelledAt]
  );
  return result.rows[0] ?? null;
}

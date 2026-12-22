import type { Pool, PoolClient } from 'pg';
import type { Allergen, RestaurantRow, VegType } from '../catalog/catalog.types.js';

type Queryable = Pool | PoolClient;

export interface CartRow {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

export interface CartItemWithDishRow {
  id: string;
  cart_id: string;
  dish_id: string;
  quantity: number;
  dish_name: string;
  restaurant_id: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[] | null;
  price_paise: number;
  prep_minutes: number;
  dish_rating: string | number;
}

export interface DishWithRestaurantRow {
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[] | null;
  price_paise: number;
  prep_minutes: number;
  is_open: boolean;
  open_hours: string;
  restaurant_description: string;
}

export async function ensureAndLockCart(
  client: PoolClient,
  userId: string
): Promise<CartRow> {
  await client.query(
    `
    INSERT INTO carts (user_id)
    VALUES ($1)
    ON CONFLICT (user_id) DO NOTHING
    `,
    [userId]
  );

  const result = await client.query<CartRow>(
    `
    SELECT id, user_id, restaurant_id, version, created_at, updated_at
    FROM carts
    WHERE user_id = $1
    FOR UPDATE
    `,
    [userId]
  );
  return result.rows[0]!;
}

export async function findOrCreateCartReadOnly(
  db: Pool,
  userId: string
): Promise<CartRow> {
  await db.query(
    `
    INSERT INTO carts (user_id)
    VALUES ($1)
    ON CONFLICT (user_id) DO NOTHING
    `,
    [userId]
  );

  const result = await db.query<CartRow>(
    `
    SELECT id, user_id, restaurant_id, version, created_at, updated_at
    FROM carts
    WHERE user_id = $1
    `,
    [userId]
  );
  return result.rows[0]!;
}

export async function findCartByUserId(
  db: Queryable,
  userId: string
): Promise<CartRow | null> {
  const result = await db.query<CartRow>(
    `
    SELECT id, user_id, restaurant_id, version, created_at, updated_at
    FROM carts
    WHERE user_id = $1
    `,
    [userId]
  );
  return result.rows[0] ?? null;
}

export async function lockCartByUserId(
  client: PoolClient,
  userId: string
): Promise<CartRow | null> {
  const result = await client.query<CartRow>(
    `
    SELECT id, user_id, restaurant_id, version, created_at, updated_at
    FROM carts
    WHERE user_id = $1
    FOR UPDATE
    `,
    [userId]
  );
  return result.rows[0] ?? null;
}

export async function findCartItemsWithDishes(
  db: Queryable,
  cartId: string
): Promise<CartItemWithDishRow[]> {
  const result = await db.query<CartItemWithDishRow>(
    `
    SELECT
      ci.id,
      ci.cart_id,
      ci.dish_id,
      ci.quantity,
      d.name AS dish_name,
      d.restaurant_id,
      d.veg_type,
      d.jain_friendly,
      d.spice_level,
      d.allergens,
      d.price_paise,
      d.prep_minutes,
      d.rating AS dish_rating
    FROM cart_items ci
    INNER JOIN dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = $1
    ORDER BY ci.created_at ASC, ci.id ASC
    `,
    [cartId]
  );
  return result.rows;
}

export async function findRestaurantRowById(
  db: Queryable,
  restaurantId: string
): Promise<RestaurantRow | null> {
  const result = await db.query<RestaurantRow>(
    `
    SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    WHERE id = $1
    `,
    [restaurantId]
  );
  return result.rows[0] ?? null;
}

export async function findDishWithRestaurant(
  db: Queryable,
  dishId: string
): Promise<DishWithRestaurantRow | null> {
  const result = await db.query<DishWithRestaurantRow>(
    `
    SELECT
      d.id AS dish_id,
      d.name AS dish_name,
      d.restaurant_id,
      d.veg_type,
      d.jain_friendly,
      d.spice_level,
      d.allergens,
      d.price_paise,
      d.prep_minutes,
      r.is_open,
      r.open_hours,
      r.description AS restaurant_description
    FROM dishes d
    INNER JOIN restaurants r ON r.id = d.restaurant_id
    WHERE d.id = $1
    `,
    [dishId]
  );
  return result.rows[0] ?? null;
}

export async function upsertCartItemQuantity(
  client: PoolClient,
  cartId: string,
  dishId: string,
  quantity: number
): Promise<void> {
  await client.query(
    `
    INSERT INTO cart_items (cart_id, dish_id, quantity)
    VALUES ($1, $2, $3)
    ON CONFLICT (cart_id, dish_id) DO UPDATE SET
      quantity = EXCLUDED.quantity,
      updated_at = NOW()
    `,
    [cartId, dishId, quantity]
  );
}

export async function updateCartItemQuantityById(
  client: PoolClient,
  itemId: string,
  cartId: string,
  quantity: number
): Promise<boolean> {
  const result = await client.query(
    `
    UPDATE cart_items
    SET quantity = $3, updated_at = NOW()
    WHERE id = $1 AND cart_id = $2
    `,
    [itemId, cartId, quantity]
  );
  return (result.rowCount ?? 0) > 0;
}

export async function deleteCartItemById(
  client: PoolClient,
  itemId: string,
  cartId: string
): Promise<boolean> {
  const result = await client.query(
    `
    DELETE FROM cart_items
    WHERE id = $1 AND cart_id = $2
    `,
    [itemId, cartId]
  );
  return (result.rowCount ?? 0) > 0;
}

export async function deleteAllCartItems(
  client: PoolClient,
  cartId: string
): Promise<number> {
  const result = await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);
  return result.rowCount ?? 0;
}

export async function updateCartRestaurantAndBumpVersion(
  client: PoolClient,
  cartId: string,
  restaurantId: string | null
): Promise<CartRow> {
  const result = await client.query<CartRow>(
    `
    UPDATE carts
    SET restaurant_id = $2,
        version = version + 1,
        updated_at = NOW()
    WHERE id = $1
    RETURNING id, user_id, restaurant_id, version, created_at, updated_at
    `,
    [cartId, restaurantId]
  );
  return result.rows[0]!;
}

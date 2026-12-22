import type { PoolClient } from 'pg';

export interface CheckoutPreviewRow {
  id: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  restaurant_id: string;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  other_charges_paise: number;
  total_paise: number;
  expires_at: Date;
  used_at: Date | null;
  created_at: Date;
}

export async function insertCheckoutPreview(
  client: PoolClient,
  input: {
    userId: string;
    cartId: string;
    cartVersion: number;
    restaurantId: string;
    subtotalPaise: number;
    deliveryFeePaise: number;
    taxPaise: number;
    otherChargesPaise: number;
    totalPaise: number;
    expiresAt: Date;
    createdAt: Date;
  }
): Promise<CheckoutPreviewRow> {
  const result = await client.query<CheckoutPreviewRow>(
    `
    INSERT INTO checkout_previews (
      user_id, cart_id, cart_version, restaurant_id,
      subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
      expires_at, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id, user_id, cart_id, cart_version, restaurant_id,
              subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
              expires_at, used_at, created_at
    `,
    [
      input.userId,
      input.cartId,
      input.cartVersion,
      input.restaurantId,
      input.subtotalPaise,
      input.deliveryFeePaise,
      input.taxPaise,
      input.otherChargesPaise,
      input.totalPaise,
      input.expiresAt,
      input.createdAt
    ]
  );
  return result.rows[0]!;
}

export async function lockCheckoutPreviewById(
  client: PoolClient,
  previewId: string
): Promise<CheckoutPreviewRow | null> {
  const result = await client.query<CheckoutPreviewRow>(
    `
    SELECT id, user_id, cart_id, cart_version, restaurant_id,
           subtotal_paise, delivery_fee_paise, tax_paise, other_charges_paise, total_paise,
           expires_at, used_at, created_at
    FROM checkout_previews
    WHERE id = $1
    FOR UPDATE
    `,
    [previewId]
  );
  return result.rows[0] ?? null;
}

export async function markCheckoutPreviewUsed(
  client: PoolClient,
  previewId: string
): Promise<boolean> {
  const result = await client.query(
    `
    UPDATE checkout_previews
    SET used_at = NOW()
    WHERE id = $1 AND used_at IS NULL
    `,
    [previewId]
  );
  return (result.rowCount ?? 0) > 0;
}

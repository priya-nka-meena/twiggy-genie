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

export interface OrderApprovalRow {
  id: string;
  user_id: string;
  preview_id: string;
  cart_id: string;
  cart_version: number;
  total_paise: number;
  expires_at: Date;
  used_at: Date | null;
  created_at: Date;
}

const ORDER_APPROVAL_COLUMNS = `
  id, user_id, preview_id, cart_id, cart_version, total_paise,
  expires_at, used_at, created_at
`;

export async function findOrderApprovalByPreviewId(
  client: PoolClient,
  previewId: string
): Promise<OrderApprovalRow | null> {
  const result = await client.query<OrderApprovalRow>(
    `
    SELECT ${ORDER_APPROVAL_COLUMNS}
    FROM order_approvals
    WHERE preview_id = $1 AND used_at IS NULL
    ORDER BY created_at DESC, id DESC
    LIMIT 1
    `,
    [previewId]
  );
  return result.rows[0] ?? null;
}

export async function insertOrderApproval(
  client: PoolClient,
  input: {
    userId: string;
    previewId: string;
    cartId: string;
    cartVersion: number;
    totalPaise: number;
    expiresAt: Date;
    createdAt: Date;
  }
): Promise<OrderApprovalRow> {
  const result = await client.query<OrderApprovalRow>(
    `
    INSERT INTO order_approvals (
      user_id, preview_id, cart_id, cart_version, total_paise,
      expires_at, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING ${ORDER_APPROVAL_COLUMNS}
    `,
    [
      input.userId,
      input.previewId,
      input.cartId,
      input.cartVersion,
      input.totalPaise,
      input.expiresAt,
      input.createdAt
    ]
  );
  return result.rows[0]!;
}

export async function supersedeOrderApprovalsForPreview(
  client: PoolClient,
  previewId: string,
  supersededAt: Date
): Promise<void> {
  await client.query(
    `
    UPDATE order_approvals
    SET used_at = $2
    WHERE preview_id = $1 AND used_at IS NULL
    `,
    [previewId, supersededAt]
  );
}

export async function lockOrderApprovalById(
  client: PoolClient,
  approvalId: string
): Promise<OrderApprovalRow | null> {
  const result = await client.query<OrderApprovalRow>(
    `
    SELECT ${ORDER_APPROVAL_COLUMNS}
    FROM order_approvals
    WHERE id = $1
    FOR UPDATE
    `,
    [approvalId]
  );
  return result.rows[0] ?? null;
}

export async function markOrderApprovalUsed(
  client: PoolClient,
  approvalId: string,
  usedAt: Date
): Promise<boolean> {
  const result = await client.query(
    `
    UPDATE order_approvals
    SET used_at = $2
    WHERE id = $1 AND used_at IS NULL
    `,
    [approvalId, usedAt]
  );
  return (result.rowCount ?? 0) > 0;
}

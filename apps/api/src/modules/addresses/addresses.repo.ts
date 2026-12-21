import type { Pool, PoolClient } from 'pg';
import type { UserAddressDTO } from '../auth/auth.types.js';

type Queryable = Pool | PoolClient;

export interface UserAddressRow {
  id: string;
  user_id: string;
  label: string;
  address_line: string;
  city: string;
  lat: number;
  lng: number;
  is_default: boolean;
  created_at: Date;
  updated_at: Date;
}

export function toUserAddressDTO(row: UserAddressRow): UserAddressDTO {
  return {
    id: row.id,
    user_id: row.user_id,
    label: row.label,
    address_line: row.address_line,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    is_default: row.is_default,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString()
  };
}

export async function listAddressesByUserId(
  db: Queryable,
  userId: string
): Promise<UserAddressRow[]> {
  const result = await db.query<UserAddressRow>(
    `
    SELECT id, user_id, label, address_line, city, lat, lng, is_default, created_at, updated_at
    FROM user_addresses
    WHERE user_id = $1
    ORDER BY is_default DESC, created_at ASC
    `,
    [userId]
  );
  return result.rows;
}

export async function findAddressByIdAndUserId(
  db: Queryable,
  addressId: string,
  userId: string
): Promise<UserAddressRow | null> {
  const result = await db.query<UserAddressRow>(
    `
    SELECT id, user_id, label, address_line, city, lat, lng, is_default, created_at, updated_at
    FROM user_addresses
    WHERE id = $1 AND user_id = $2
    `,
    [addressId, userId]
  );
  return result.rows[0] ?? null;
}

export async function countAddressesByUserId(db: Queryable, userId: string): Promise<number> {
  const result = await db.query<{ count: number }>(
    'SELECT COUNT(*)::int AS count FROM user_addresses WHERE user_id = $1',
    [userId]
  );
  return result.rows[0]?.count ?? 0;
}

export async function clearDefaultAddressForUser(
  client: PoolClient,
  userId: string
): Promise<void> {
  await client.query(
    `
    UPDATE user_addresses
    SET is_default = FALSE, updated_at = NOW()
    WHERE user_id = $1 AND is_default = TRUE
    `,
    [userId]
  );
}

export async function insertAddress(
  client: PoolClient,
  input: {
    userId: string;
    label: string;
    addressLine: string;
    city: string;
    lat: number;
    lng: number;
    isDefault: boolean;
  }
): Promise<UserAddressRow> {
  const result = await client.query<UserAddressRow>(
    `
    INSERT INTO user_addresses (user_id, label, address_line, city, lat, lng, is_default)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id, user_id, label, address_line, city, lat, lng, is_default, created_at, updated_at
    `,
    [
      input.userId,
      input.label,
      input.addressLine,
      input.city,
      input.lat,
      input.lng,
      input.isDefault
    ]
  );
  return result.rows[0]!;
}

export async function updateAddressByIdAndUserId(
  client: PoolClient,
  input: {
    addressId: string;
    userId: string;
    label?: string;
    addressLine?: string;
    city?: string;
    lat?: number;
    lng?: number;
    isDefault?: boolean;
  }
): Promise<UserAddressRow | null> {
  const setClauses: string[] = [];
  const params: unknown[] = [input.addressId, input.userId];

  if (input.label !== undefined) {
    params.push(input.label);
    setClauses.push(`label = $${params.length}`);
  }
  if (input.addressLine !== undefined) {
    params.push(input.addressLine);
    setClauses.push(`address_line = $${params.length}`);
  }
  if (input.city !== undefined) {
    params.push(input.city);
    setClauses.push(`city = $${params.length}`);
  }
  if (input.lat !== undefined) {
    params.push(input.lat);
    setClauses.push(`lat = $${params.length}`);
  }
  if (input.lng !== undefined) {
    params.push(input.lng);
    setClauses.push(`lng = $${params.length}`);
  }
  if (input.isDefault !== undefined) {
    params.push(input.isDefault);
    setClauses.push(`is_default = $${params.length}`);
  }

  if (setClauses.length === 0) {
    return findAddressByIdAndUserId(client, input.addressId, input.userId);
  }

  setClauses.push('updated_at = NOW()');

  const result = await client.query<UserAddressRow>(
    `
    UPDATE user_addresses
    SET ${setClauses.join(', ')}
    WHERE id = $1 AND user_id = $2
    RETURNING id, user_id, label, address_line, city, lat, lng, is_default, created_at, updated_at
    `,
    params
  );

  return result.rows[0] ?? null;
}

export async function deleteAddressByIdAndUserId(
  db: Queryable,
  addressId: string,
  userId: string
): Promise<boolean> {
  const result = await db.query(
    'DELETE FROM user_addresses WHERE id = $1 AND user_id = $2',
    [addressId, userId]
  );
  return (result.rowCount ?? 0) > 0;
}

import type { Pool, PoolClient } from 'pg';
import type { Allergen, DietType } from '../catalog/catalog.types.js';
import type { TokenKind, UserDTO, UserProfileDTO } from './auth.types.js';

type Queryable = Pool | PoolClient;

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  created_at: Date;
  updated_at: Date;
}

export interface UserProfileRow {
  user_id: string;
  diet: DietType | null;
  allergens: Allergen[] | null;
  default_city: string | null;
  default_budget_paise: number | null;
  max_spice_level: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface AuthTokenLookupRow {
  token_id: string;
  user_id: string;
  token_kind: TokenKind;
  expires_at: Date;
  revoked_at: Date | null;
}

export function toUserDTO(row: Omit<UserRow, 'password_hash'>): UserDTO {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString()
  };
}

export function toUserProfileDTO(row: UserProfileRow): UserProfileDTO {
  return {
    user_id: row.user_id,
    diet: row.diet,
    allergens: row.allergens,
    default_city: row.default_city,
    default_budget_paise: row.default_budget_paise,
    max_spice_level: row.max_spice_level,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString()
  };
}

export async function findUserByEmail(
  db: Queryable,
  email: string
): Promise<UserRow | null> {
  const result = await db.query<UserRow>(
    `
    SELECT id, email, password_hash, full_name, created_at, updated_at
    FROM users
    WHERE LOWER(email) = LOWER($1)
    `,
    [email]
  );
  return result.rows[0] ?? null;
}

export async function findUserById(
  db: Queryable,
  userId: string
): Promise<Omit<UserRow, 'password_hash'> | null> {
  const result = await db.query<Omit<UserRow, 'password_hash'>>(
    `
    SELECT id, email, full_name, created_at, updated_at
    FROM users
    WHERE id = $1
    `,
    [userId]
  );
  return result.rows[0] ?? null;
}

export async function insertUser(
  db: Queryable,
  input: { email: string; passwordHash: string; fullName: string }
): Promise<Omit<UserRow, 'password_hash'>> {
  const result = await db.query<Omit<UserRow, 'password_hash'>>(
    `
    INSERT INTO users (email, password_hash, full_name)
    VALUES ($1, $2, $3)
    RETURNING id, email, full_name, created_at, updated_at
    `,
    [input.email, input.passwordHash, input.fullName]
  );
  return result.rows[0]!;
}

export async function insertUserProfile(
  db: Queryable,
  input: {
    userId: string;
    diet: DietType | null;
    allergens: readonly Allergen[] | null;
    defaultCity: string | null;
    defaultBudgetPaise: number | null;
    maxSpiceLevel: number | null;
  }
): Promise<UserProfileRow> {
  const result = await db.query<UserProfileRow>(
    `
    INSERT INTO user_profiles (
      user_id, diet, allergens, default_city, default_budget_paise, max_spice_level
    ) VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING user_id, diet, allergens, default_city, default_budget_paise, max_spice_level, created_at, updated_at
    `,
    [
      input.userId,
      input.diet,
      input.allergens === null ? null : [...input.allergens],
      input.defaultCity,
      input.defaultBudgetPaise,
      input.maxSpiceLevel
    ]
  );
  return result.rows[0]!;
}

export async function findUserProfileByUserId(
  db: Queryable,
  userId: string
): Promise<UserProfileRow | null> {
  const result = await db.query<UserProfileRow>(
    `
    SELECT user_id, diet, allergens, default_city, default_budget_paise, max_spice_level, created_at, updated_at
    FROM user_profiles
    WHERE user_id = $1
    `,
    [userId]
  );
  return result.rows[0] ?? null;
}

export async function insertAuthToken(
  db: Queryable,
  input: {
    userId: string;
    tokenHash: string;
    tokenKind: TokenKind;
    expiresAt: Date;
  }
): Promise<{ id: string; expires_at: Date }> {
  const result = await db.query<{ id: string; expires_at: Date }>(
    `
    INSERT INTO auth_tokens (user_id, token_hash, token_kind, expires_at)
    VALUES ($1, $2, $3, $4)
    RETURNING id, expires_at
    `,
    [input.userId, input.tokenHash, input.tokenKind, input.expiresAt]
  );
  return result.rows[0]!;
}

export async function findActiveTokenByHash(
  db: Queryable,
  tokenHash: string
): Promise<AuthTokenLookupRow | null> {
  const result = await db.query<AuthTokenLookupRow>(
    `
    SELECT id AS token_id, user_id, token_kind, expires_at, revoked_at
    FROM auth_tokens
    WHERE token_hash = $1
      AND revoked_at IS NULL
      AND expires_at > NOW()
    `,
    [tokenHash]
  );
  return result.rows[0] ?? null;
}

export async function revokeTokenById(db: Queryable, tokenId: string): Promise<void> {
  await db.query(
    `
    UPDATE auth_tokens
    SET revoked_at = NOW()
    WHERE id = $1 AND revoked_at IS NULL
    `,
    [tokenId]
  );
}

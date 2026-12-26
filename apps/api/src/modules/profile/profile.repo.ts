import type { PoolClient } from 'pg';
import type { Allergen, DietType } from '../catalog/catalog.types.js';
import type { UserProfileRow, UserRow } from '../auth/auth.repo.js';

export interface UpdateProfileRepoInput {
  userId: string;
  diet?: DietType | null;
  allergens?: readonly Allergen[] | null;
  defaultCity?: string | null;
  defaultBudgetPaise?: number | null;
  maxSpiceLevel?: number | null;
}

export async function updateUserFullName(
  client: PoolClient,
  userId: string,
  fullName: string
): Promise<Omit<UserRow, 'password_hash'> | null> {
  const result = await client.query<Omit<UserRow, 'password_hash'>>(
    `
    UPDATE users
    SET full_name = $2,
        updated_at = NOW()
    WHERE id = $1
    RETURNING id, email, full_name, created_at, updated_at
    `,
    [userId, fullName]
  );
  return result.rows[0] ?? null;
}

export async function updateUserProfileRow(
  client: PoolClient,
  input: UpdateProfileRepoInput
): Promise<UserProfileRow | null> {
  const setClauses: string[] = [];
  const params: unknown[] = [input.userId];

  if (input.diet !== undefined) {
    params.push(input.diet);
    setClauses.push(`diet = $${params.length}`);
  }
  if (input.allergens !== undefined) {
    params.push(input.allergens === null ? null : [...input.allergens]);
    setClauses.push(`allergens = $${params.length}`);
  }
  if (input.defaultCity !== undefined) {
    params.push(input.defaultCity);
    setClauses.push(`default_city = $${params.length}`);
  }
  if (input.defaultBudgetPaise !== undefined) {
    params.push(input.defaultBudgetPaise);
    setClauses.push(`default_budget_paise = $${params.length}`);
  }
  if (input.maxSpiceLevel !== undefined) {
    params.push(input.maxSpiceLevel);
    setClauses.push(`max_spice_level = $${params.length}`);
  }

  if (setClauses.length === 0) {
    const current = await client.query<UserProfileRow>(
      `
      SELECT user_id, diet, allergens, default_city, default_budget_paise, max_spice_level, created_at, updated_at
      FROM user_profiles
      WHERE user_id = $1
      `,
      [input.userId]
    );
    return current.rows[0] ?? null;
  }

  setClauses.push('updated_at = NOW()');

  const result = await client.query<UserProfileRow>(
    `
    UPDATE user_profiles
    SET ${setClauses.join(', ')}
    WHERE user_id = $1
    RETURNING user_id, diet, allergens, default_city, default_budget_paise, max_spice_level, created_at, updated_at
    `,
    params
  );

  return result.rows[0] ?? null;
}

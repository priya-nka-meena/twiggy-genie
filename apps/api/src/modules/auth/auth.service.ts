import type { Pool } from 'pg';
import { loadEnv } from '../../config/env.js';
import { withTransaction } from '../../db/pool.js';
import type { Allergen, DietType } from '../catalog/catalog.types.js';
import {
  findUserByEmail,
  findUserProfileByUserId,
  insertAuthToken,
  insertUser,
  insertUserProfile,
  revokeTokenById,
  toUserDTO,
  toUserProfileDTO
} from './auth.repo.js';
import type { AuthResultDTO } from './auth.types.js';
import { generateOpaqueToken, hashPassword, verifyPassword } from './crypto.js';

export class AuthError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface SignupInput {
  email: string;
  password: string;
  full_name: string;
  diet?: DietType;
  allergens?: readonly Allergen[];
  default_city?: string | null;
  default_budget_paise?: number | null;
  max_spice_level?: number;
}

export interface LoginInput {
  email: string;
  password: string;
}

function getSessionExpiry(): Date {
  const env = loadEnv();
  return new Date(Date.now() + env.AUTH_TOKEN_TTL_HOURS * 60 * 60 * 1000);
}

export async function signup(pool: Pool, input: SignupInput): Promise<AuthResultDTO> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);
  const { rawToken, tokenHash } = generateOpaqueToken();
  const expiresAt = getSessionExpiry();

  try {
    return await withTransaction(pool, async (client) => {
      const existing = await findUserByEmail(client, normalizedEmail);
      if (existing) {
        throw new AuthError(409, 'An account with this email already exists');
      }

      const userRow = await insertUser(client, {
        email: normalizedEmail,
        passwordHash,
        fullName: input.full_name.trim()
      });

      const profileRow = await insertUserProfile(client, {
        userId: userRow.id,
        diet: input.diet ?? null,
        allergens: input.allergens ? Array.from(new Set(input.allergens)) : null,
        defaultCity: input.default_city ?? null,
        defaultBudgetPaise: input.default_budget_paise ?? null,
        maxSpiceLevel: input.max_spice_level ?? null
      });

      const tokenRow = await insertAuthToken(client, {
        userId: userRow.id,
        tokenHash,
        tokenKind: 'session',
        expiresAt
      });

      return {
        token: rawToken,
        expires_at: tokenRow.expires_at.toISOString(),
        token_kind: 'session',
        user: toUserDTO(userRow),
        profile: toUserProfileDTO(profileRow)
      };
    });
  } catch (err) {
    if (err instanceof AuthError) {
      throw err;
    }
    // Handle concurrent signup race condition on unique email index
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === '23505'
    ) {
      throw new AuthError(409, 'An account with this email already exists');
    }
    throw err;
  }
}

export async function login(pool: Pool, input: LoginInput): Promise<AuthResultDTO> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const userRow = await findUserByEmail(pool, normalizedEmail);

  if (!userRow) {
    throw new AuthError(401, 'Invalid email or password');
  }

  const valid = await verifyPassword(userRow.password_hash, input.password);
  if (!valid) {
    throw new AuthError(401, 'Invalid email or password');
  }

  const profileRow = await findUserProfileByUserId(pool, userRow.id);
  if (!profileRow) {
    throw new AuthError(500, 'User profile is missing');
  }

  const { rawToken, tokenHash } = generateOpaqueToken();
  const expiresAt = getSessionExpiry();

  const tokenRow = await insertAuthToken(pool, {
    userId: userRow.id,
    tokenHash,
    tokenKind: 'session',
    expiresAt
  });

  return {
    token: rawToken,
    expires_at: tokenRow.expires_at.toISOString(),
    token_kind: 'session',
    user: toUserDTO(userRow),
    profile: toUserProfileDTO(profileRow)
  };
}

export async function logout(pool: Pool, tokenId: string): Promise<void> {
  await revokeTokenById(pool, tokenId);
}

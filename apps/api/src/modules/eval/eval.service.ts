import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { loadEnv } from '../../config/env.js';
import { withTransaction } from '../../db/pool.js';
import { convertInrToPaiseStrict } from '../../db/seed.js';
import {
  insertAuthToken,
  insertUser,
  insertUserProfile,
  toUserDTO,
  toUserProfileDTO
} from '../auth/auth.repo.js';
import { AuthError } from '../auth/auth.service.js';
import type { AuthResultDTO } from '../auth/auth.types.js';
import { generateOpaqueToken, hashPassword } from '../auth/crypto.js';
import type { Allergen, DietType } from '../catalog/catalog.types.js';

export interface IssueEvalTokenInput {
  diet?: DietType;
  allergens?: readonly Allergen[];
  city?: string | null;
  budget_paise?: number | null;
  budget_inr?: number | null;
  max_spice_level?: number;
  ttl_seconds?: number;
}

export async function issueEvalToken(
  pool: Pool,
  input: IssueEvalTokenInput
): Promise<AuthResultDTO> {
  const env = loadEnv();

  let budgetPaise: number | null = null;
  if (input.budget_paise !== undefined && input.budget_paise !== null) {
    budgetPaise = input.budget_paise;
  }
  if (input.budget_inr !== undefined && input.budget_inr !== null) {
    let converted: number;
    try {
      converted = convertInrToPaiseStrict(input.budget_inr);
    } catch (err) {
      throw new AuthError(400, err instanceof Error ? err.message : 'Invalid budget_inr');
    }
    if (budgetPaise !== null && budgetPaise !== converted) {
      throw new AuthError(400, 'budget_paise and budget_inr do not match');
    }
    budgetPaise = converted;
  }

  const ttlSeconds = input.ttl_seconds ?? env.EVAL_TOKEN_TTL_SECONDS;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const { rawToken, tokenHash } = generateOpaqueToken();

  const evalSuffix = randomUUID();
  const evalEmail = `eval-${evalSuffix}@eval.twiggy.local`;
  // Unusable random password hash so eval accounts cannot be logged into via /login
  const passwordHash = await hashPassword(randomUUID());

  return withTransaction(pool, async (client) => {
    const userRow = await insertUser(client, {
      email: evalEmail,
      passwordHash,
      fullName: `Eval User ${evalSuffix.slice(0, 8)}`
    });

    const profileRow = await insertUserProfile(client, {
      userId: userRow.id,
      diet: input.diet ?? 'nonveg',
      allergens: input.allergens ? Array.from(new Set(input.allergens)) : [],
      defaultCity: input.city ?? null,
      defaultBudgetPaise: budgetPaise,
      maxSpiceLevel: input.max_spice_level ?? 5
    });

    const tokenRow = await insertAuthToken(client, {
      userId: userRow.id,
      tokenHash,
      tokenKind: 'eval',
      expiresAt
    });

    return {
      token: rawToken,
      expires_at: tokenRow.expires_at.toISOString(),
      token_kind: 'eval',
      user: toUserDTO(userRow),
      profile: toUserProfileDTO(profileRow)
    };
  });
}

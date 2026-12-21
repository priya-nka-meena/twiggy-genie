import type { Pool } from 'pg';
import { withTransaction } from '../../db/pool.js';
import {
  findUserById,
  findUserProfileByUserId,
  toUserDTO,
  toUserProfileDTO
} from '../auth/auth.repo.js';
import { AuthError } from '../auth/auth.service.js';
import type { UserDTO, UserProfileDTO } from '../auth/auth.types.js';
import type { Allergen, DietType } from '../catalog/catalog.types.js';
import { updateUserFullName, updateUserProfileRow } from './profile.repo.js';

export interface ProfileBundleDTO {
  user: UserDTO;
  profile: UserProfileDTO;
}

export interface UpdateProfileInput {
  full_name?: string;
  diet?: DietType;
  allergens?: readonly Allergen[];
  default_city?: string | null;
  default_budget_paise?: number | null;
  max_spice_level?: number;
}

export async function getMyProfile(pool: Pool, userId: string): Promise<ProfileBundleDTO> {
  const [userRow, profileRow] = await Promise.all([
    findUserById(pool, userId),
    findUserProfileByUserId(pool, userId)
  ]);

  if (!userRow || !profileRow) {
    throw new AuthError(404, 'User profile not found');
  }

  return {
    user: toUserDTO(userRow),
    profile: toUserProfileDTO(profileRow)
  };
}

export async function updateMyProfile(
  pool: Pool,
  userId: string,
  input: UpdateProfileInput
): Promise<ProfileBundleDTO> {
  return withTransaction(pool, async (client) => {
    const userRow =
      input.full_name !== undefined
        ? await updateUserFullName(client, userId, input.full_name.trim())
        : await findUserById(client, userId);

    if (!userRow) {
      throw new AuthError(404, 'User not found');
    }

    const profileRow = await updateUserProfileRow(client, {
      userId,
      ...(input.diet !== undefined ? { diet: input.diet } : {}),
      ...(input.allergens !== undefined
        ? { allergens: Array.from(new Set(input.allergens)) }
        : {}),
      ...(input.default_city !== undefined ? { defaultCity: input.default_city } : {}),
      ...(input.default_budget_paise !== undefined
        ? { defaultBudgetPaise: input.default_budget_paise }
        : {}),
      ...(input.max_spice_level !== undefined ? { maxSpiceLevel: input.max_spice_level } : {})
    });

    if (!profileRow) {
      throw new AuthError(404, 'User profile not found');
    }

    return {
      user: toUserDTO(userRow),
      profile: toUserProfileDTO(profileRow)
    };
  });
}

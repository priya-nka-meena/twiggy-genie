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
import { listAddressesByUserId } from '../addresses/addresses.repo.js';
import type { Allergen, DietType } from '../catalog/catalog.types.js';
import { resolveDeliveryLocation } from '../catalog/location.js';
import { updateUserFullName, updateUserProfileRow } from './profile.repo.js';

export interface ProfileBundleDTO {
  user: UserDTO;
  profile: UserProfileDTO;
}

export interface UpdateProfileInput {
  full_name?: string;
  diet?: DietType | null;
  allergens?: readonly Allergen[] | null;
  default_city?: string | null;
  default_budget_paise?: number | null;
  max_spice_level?: number | null;
}

export interface DeliveryLocationDTO {
  resolved: boolean;
  source: 'default_address' | 'profile_city' | null;
  city: string | null;
  has_coordinates: boolean;
}

export async function getDeliveryLocation(
  pool: Pool,
  userId: string
): Promise<DeliveryLocationDTO> {
  const [profile, addresses] = await Promise.all([
    findUserProfileByUserId(pool, userId),
    listAddressesByUserId(pool, userId)
  ]);

  const defaultAddress = addresses.find((a) => a.is_default);
  const location = resolveDeliveryLocation({
    ...(profile?.default_city ? { profileCity: profile.default_city } : {}),
    ...(defaultAddress
      ? {
          defaultAddress: {
            lat: defaultAddress.lat,
            lng: defaultAddress.lng,
            city: defaultAddress.city
          }
        }
      : {})
  });

  const hasCoordinates = location.coordinates !== undefined;
  const source =
    location.source === 'default_address' || location.source === 'profile_city'
      ? location.source
      : null;
  return {
    resolved: hasCoordinates,
    source,
    city: location.city ?? null,
    has_coordinates: hasCoordinates
  };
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
        ? { allergens: input.allergens === null ? null : Array.from(new Set(input.allergens)) }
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

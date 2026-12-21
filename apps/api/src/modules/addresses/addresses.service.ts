import type { Pool } from 'pg';
import { withTransaction } from '../../db/pool.js';
import { AuthError } from '../auth/auth.service.js';
import type { UserAddressDTO } from '../auth/auth.types.js';
import {
  clearDefaultAddressForUser,
  countAddressesByUserId,
  deleteAddressByIdAndUserId,
  findAddressByIdAndUserId,
  insertAddress,
  listAddressesByUserId,
  toUserAddressDTO,
  updateAddressByIdAndUserId
} from './addresses.repo.js';

export interface CreateAddressInput {
  label: string;
  address_line: string;
  city: string;
  lat: number;
  lng: number;
  is_default?: boolean;
}

export interface UpdateAddressInput {
  label?: string;
  address_line?: string;
  city?: string;
  lat?: number;
  lng?: number;
  is_default?: boolean;
}

export async function listUserAddresses(
  pool: Pool,
  userId: string
): Promise<UserAddressDTO[]> {
  const rows = await listAddressesByUserId(pool, userId);
  return rows.map(toUserAddressDTO);
}

export async function getUserAddress(
  pool: Pool,
  userId: string,
  addressId: string
): Promise<UserAddressDTO> {
  const row = await findAddressByIdAndUserId(pool, addressId, userId);
  if (!row) {
    throw new AuthError(404, 'Address not found');
  }
  return toUserAddressDTO(row);
}

export async function createUserAddress(
  pool: Pool,
  userId: string,
  input: CreateAddressInput
): Promise<UserAddressDTO> {
  return withTransaction(pool, async (client) => {
    const existingCount = await countAddressesByUserId(client, userId);
    const shouldBeDefault = input.is_default === true || existingCount === 0;

    if (shouldBeDefault) {
      await clearDefaultAddressForUser(client, userId);
    }

    const row = await insertAddress(client, {
      userId,
      label: input.label.trim(),
      addressLine: input.address_line.trim(),
      city: input.city.trim(),
      lat: input.lat,
      lng: input.lng,
      isDefault: shouldBeDefault
    });

    return toUserAddressDTO(row);
  });
}

export async function updateUserAddress(
  pool: Pool,
  userId: string,
  addressId: string,
  input: UpdateAddressInput
): Promise<UserAddressDTO> {
  return withTransaction(pool, async (client) => {
    const existing = await findAddressByIdAndUserId(client, addressId, userId);
    if (!existing) {
      throw new AuthError(404, 'Address not found');
    }

    if (input.is_default === true) {
      await clearDefaultAddressForUser(client, userId);
    }

    const updated = await updateAddressByIdAndUserId(client, {
      addressId,
      userId,
      ...(input.label !== undefined ? { label: input.label.trim() } : {}),
      ...(input.address_line !== undefined ? { addressLine: input.address_line.trim() } : {}),
      ...(input.city !== undefined ? { city: input.city.trim() } : {}),
      ...(input.lat !== undefined ? { lat: input.lat } : {}),
      ...(input.lng !== undefined ? { lng: input.lng } : {}),
      ...(input.is_default !== undefined ? { isDefault: input.is_default } : {})
    });

    if (!updated) {
      throw new AuthError(404, 'Address not found');
    }

    return toUserAddressDTO(updated);
  });
}

export async function deleteUserAddress(
  pool: Pool,
  userId: string,
  addressId: string
): Promise<void> {
  const deleted = await deleteAddressByIdAndUserId(pool, addressId, userId);
  if (!deleted) {
    throw new AuthError(404, 'Address not found');
  }
}

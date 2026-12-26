import type { Allergen, DietType } from '../catalog/catalog.types.js';

export type TokenKind = 'session' | 'eval';

export interface AuthContext {
  userId: string;
  tokenId: string;
  tokenKind: TokenKind;
}

export interface UserDTO {
  id: string;
  email: string;
  full_name: string;
  created_at: string;
  updated_at: string;
}

export interface UserProfileDTO {
  user_id: string;
  diet: DietType | null;
  allergens: Allergen[] | null;
  default_city: string | null;
  default_budget_paise: number | null;
  max_spice_level: number | null;
  created_at: string;
  updated_at: string;
}

export interface UserAddressDTO {
  id: string;
  user_id: string;
  label: string;
  address_line: string;
  city: string;
  lat: number;
  lng: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface AuthResultDTO {
  token: string;
  expires_at: string;
  token_kind: TokenKind;
  user: UserDTO;
  profile: UserProfileDTO;
}

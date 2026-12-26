import type { Pool } from 'pg';
import { SUPPORTED_CITIES, type Coordinates } from '../../config/cityCenters.js';
import { convertInrToPaiseStrict } from '../../db/seed.js';
import { listAddressesByUserId } from '../addresses/addresses.repo.js';
import { findUserProfileByUserId } from '../auth/auth.repo.js';
import { findDishes, findRestaurantById, findRestaurants } from './catalog.repo.js';
import { resolveDeliveryLocation, type DeliveryLocationAddress } from './location.js';
import type {
  Allergen,
  DietType,
  DishDTO,
  DishFilter,
  DishRow,
  RestaurantDTO,
  RestaurantFilter,
  RestaurantRow,
  RestaurantSortBy
} from './catalog.types.js';
import {
  buildAllergenSafetyNote,
  resolveEffectiveDiet,
  resolveEffectiveMaxPricePaise,
  resolveEffectiveMaxSpice,
  resolveExcludedAllergens
} from '../guardrails/index.js';
import { calculateDeliveryEta, validateCoordinates } from './geo.js';
import { isRestaurantCurrentlyOpen } from './openHours.js';

export {
  buildAllergenSafetyNote,
  resolveEffectiveDiet,
  resolveEffectiveMaxPricePaise,
  resolveEffectiveMaxSpice,
  resolveExcludedAllergens
};

export class CatalogValidationError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'CatalogValidationError';
  }
}

export function resolveMaxPricePaiseInput(
  maxPricePaise?: number,
  maxPriceInr?: number
): number | undefined {
  let convertedInr: number | undefined;
  if (maxPriceInr !== undefined) {
    try {
      convertedInr = convertInrToPaiseStrict(maxPriceInr);
    } catch (err) {
      throw new CatalogValidationError(
        400,
        err instanceof Error ? err.message : 'Invalid max_price_inr'
      );
    }
  }
  if (maxPricePaise !== undefined && convertedInr !== undefined && maxPricePaise !== convertedInr) {
    throw new CatalogValidationError(400, 'max_price_paise and max_price_inr do not match');
  }
  return maxPricePaise ?? convertedInr;
}

/**
 * Display-only INR conversion from canonical integer paise.
 */
export function paiseToInrDisplay(pricePaise: number): number {
  return Number((pricePaise / 100).toFixed(2));
}

export function toRestaurantDTO(
  row: RestaurantRow,
  now: Date = new Date(),
  destinationCoords?: Coordinates
): RestaurantDTO {
  const dto: RestaurantDTO = {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: Number(row.rating),
    open_hours: row.open_hours,
    is_open: row.is_open,
    is_currently_open: isRestaurantCurrentlyOpen(row.is_open, row.open_hours, now),
    price_band: row.price_band
  };

  if (row.min_dish_price_paise !== undefined && row.min_dish_price_paise !== null) {
    dto.min_dish_price_paise = row.min_dish_price_paise;
    dto.min_dish_price_inr = paiseToInrDisplay(row.min_dish_price_paise);
  }
  if (row.min_prep_minutes !== undefined && row.min_prep_minutes !== null) {
    dto.min_prep_minutes = row.min_prep_minutes;
  }

  if (destinationCoords !== undefined) {
    const prepForEta = row.min_prep_minutes ?? 0;
    const eta = calculateDeliveryEta(
      prepForEta,
      { lat: row.lat, lng: row.lng },
      destinationCoords
    );
    dto.distance_km = eta.distance_km;
    dto.estimated_travel_minutes = eta.travel_minutes;
    if (row.min_prep_minutes !== undefined && row.min_prep_minutes !== null) {
      dto.eta_minutes = eta.eta_minutes;
    }
  }

  return dto;
}

export function toDishDTO(row: DishRow): DishDTO {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly,
    spice_level: row.spice_level,
    allergens: row.allergens,
    allergen_safety_note: buildAllergenSafetyNote(row.allergens),
    price_paise: row.price_paise,
    price_inr: paiseToInrDisplay(row.price_paise),
    prep_minutes: row.prep_minutes,
    rating: Number(row.rating)
  };
}

interface UserSafetyContext {
  profileDiet?: DietType;
  profileAllergens: Allergen[];
  profileDefaultCity?: string;
  profileBudgetPaise?: number | null;
  profileMaxSpice?: number;
  defaultAddress?: DeliveryLocationAddress;
}

async function loadUserSafetyContext(
  pool: Pool,
  userId?: string
): Promise<UserSafetyContext> {
  if (!userId) {
    return { profileAllergens: [] };
  }

  const [profile, addresses] = await Promise.all([
    findUserProfileByUserId(pool, userId),
    listAddressesByUserId(pool, userId)
  ]);

  const defaultAddr = addresses.find((a) => a.is_default);

  return {
    ...(profile?.diet != null ? { profileDiet: profile.diet } : {}),
    profileAllergens: profile?.allergens ?? [],
    ...(profile?.default_city ? { profileDefaultCity: profile.default_city } : {}),
    ...(profile ? { profileBudgetPaise: profile.default_budget_paise } : {}),
    ...(profile?.max_spice_level != null ? { profileMaxSpice: profile.max_spice_level } : {}),
    ...(defaultAddr
      ? {
          defaultAddress: {
            lat: defaultAddr.lat,
            lng: defaultAddr.lng,
            city: defaultAddr.city
          }
        }
      : {})
  };
}

export interface SearchRestaurantsInput {
  userId?: string;
  city?: string;
  cuisine?: string;
  includeClosed?: boolean;
  isOpen?: boolean;
  minRating?: number;
  priceBand?: number;
  diet?: DietType;
  vegOnly?: boolean;
  jainFriendly?: boolean;
  allergens?: readonly Allergen[];
  maxPricePaise?: number;
  maxPriceInr?: number;
  maxSpiceLevel?: number;
  maxEtaMinutes?: number;
  lat?: number;
  lng?: number;
  query?: string;
  sortBy?: RestaurantSortBy;
  limit?: number;
  offset?: number;
  now?: Date;
}

export interface PublicSearchLocation {
  resolved: boolean;
  source?: 'explicit_coordinates' | 'explicit_city' | 'default_address' | 'profile_city';
  city?: string;
}

export interface SearchRestaurantsResult {
  restaurants: RestaurantDTO[];
  location: PublicSearchLocation;
}

export async function searchRestaurants(
  pool: Pool,
  input: SearchRestaurantsInput = {}
): Promise<SearchRestaurantsResult> {
  const now = input.now ?? new Date();
  const userCtx = await loadUserSafetyContext(pool, input.userId);

  let requestDiet: DietType | undefined = input.diet;
  if (input.vegOnly === true) {
    requestDiet = resolveEffectiveDiet(requestDiet, 'veg');
  }
  if (input.jainFriendly === true) {
    requestDiet = resolveEffectiveDiet(requestDiet, 'jain');
  }

  const effectiveDiet = resolveEffectiveDiet(userCtx.profileDiet, requestDiet);
  const excludedAllergens = resolveExcludedAllergens(
    userCtx.profileAllergens,
    input.allergens ?? []
  );
  const requestMaxPricePaise = resolveMaxPricePaiseInput(
    input.maxPricePaise,
    input.maxPriceInr
  );
  const effectiveMaxPricePaise = resolveEffectiveMaxPricePaise(
    userCtx.profileBudgetPaise,
    requestMaxPricePaise
  );
  const effectiveMaxSpice = resolveEffectiveMaxSpice(
    userCtx.profileMaxSpice,
    input.maxSpiceLevel
  );

  const needsEta = input.maxEtaMinutes !== undefined || input.sortBy === 'eta';

  if (input.lat !== undefined || input.lng !== undefined) {
    if (input.lat === undefined || input.lng === undefined) {
      throw new CatalogValidationError(400, 'Both lat and lng must be provided together');
    }
    try {
      validateCoordinates({ lat: input.lat, lng: input.lng }, 'destination coordinates');
    } catch (err) {
      throw new CatalogValidationError(
        400,
        err instanceof Error ? err.message : 'Invalid coordinates'
      );
    }
  }

  const location = resolveDeliveryLocation({
    ...(input.lat !== undefined ? { lat: input.lat } : {}),
    ...(input.lng !== undefined ? { lng: input.lng } : {}),
    ...(input.city !== undefined ? { requestedCity: input.city } : {}),
    ...(userCtx.profileDefaultCity !== undefined
      ? { profileCity: userCtx.profileDefaultCity }
      : {}),
    ...(userCtx.defaultAddress !== undefined ? { defaultAddress: userCtx.defaultAddress } : {}),
    requireCoordinates: needsEta
  });

  if (location.unsupportedCity !== undefined) {
    throw new CatalogValidationError(
      400,
      `Unsupported city '${location.unsupportedCity}'. Supported cities: ${SUPPORTED_CITIES.join(', ')}`
    );
  }
  if (location.locationRequired) {
    throw new CatalogValidationError(
      400,
      'A delivery city, saved address, or coordinates are required for ETA-based search'
    );
  }

  const effectiveCity = location.city;
  const destinationCoords = location.coordinates;

  const includeClosed = input.includeClosed === true || input.isOpen === false;
  const limit = input.limit ?? 20;
  const offset = input.offset ?? 0;

  const repoFilter: RestaurantFilter = {
    ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
    ...(input.cuisine !== undefined ? { cuisine: input.cuisine } : {}),
    ...(input.isOpen !== undefined
      ? { isOpen: input.isOpen }
      : !includeClosed
        ? { isOpen: true }
        : {}),
    ...(input.minRating !== undefined ? { minRating: input.minRating } : {}),
    ...(input.priceBand !== undefined ? { priceBand: input.priceBand } : {}),
    ...(effectiveDiet !== undefined ? { diet: effectiveDiet } : {}),
    ...(excludedAllergens.length > 0 ? { excludedAllergens } : {}),
    ...(effectiveMaxPricePaise !== undefined ? { maxPricePaise: effectiveMaxPricePaise } : {}),
    ...(effectiveMaxSpice !== undefined ? { maxSpice: effectiveMaxSpice } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(input.sortBy === 'price' ? { sortBy: 'price' } : { sortBy: 'rating' })
  };

  // When filtering by open-hours or ETA in service layer, fetch matching rows from SQL
  // (at most 120 restaurants) and apply open_hours + ETA + pagination accurately.
  const rows = await findRestaurants(pool, repoFilter);

  let results = rows.map((row) => toRestaurantDTO(row, now, destinationCoords));

  if (!includeClosed) {
    results = results.filter((r) => r.is_currently_open);
  }

  if (input.maxEtaMinutes !== undefined) {
    results = results.filter(
      (r) => r.eta_minutes !== undefined && r.eta_minutes <= input.maxEtaMinutes!
    );
  }

  if (input.sortBy === 'eta') {
    results.sort(
      (a, b) =>
        (a.eta_minutes ?? Number.MAX_SAFE_INTEGER) - (b.eta_minutes ?? Number.MAX_SAFE_INTEGER) ||
        b.rating - a.rating ||
        a.id.localeCompare(b.id)
    );
  } else if (input.sortBy === 'price') {
    results.sort(
      (a, b) =>
        (a.min_dish_price_paise ?? Number.MAX_SAFE_INTEGER) -
          (b.min_dish_price_paise ?? Number.MAX_SAFE_INTEGER) ||
        b.rating - a.rating ||
        a.id.localeCompare(b.id)
    );
  }

  const restaurants = results.slice(offset, offset + limit);
  const publicLocation: PublicSearchLocation = {
    resolved: location.coordinates !== undefined
  };
  if (location.source !== undefined) {
    publicLocation.source = location.source;
  }
  if (location.city !== undefined) {
    publicLocation.city = location.city;
  }
  return { restaurants, location: publicLocation };
}

export async function getRestaurantById(
  pool: Pool,
  id: string,
  now: Date = new Date()
): Promise<RestaurantDTO | null> {
  const row = await findRestaurantById(pool, id);
  return row ? toRestaurantDTO(row, now) : null;
}

export interface SearchDishesInput extends Omit<DishFilter, 'diet' | 'excludedAllergens'> {
  userId?: string;
  profileDiet?: DietType;
  requestDiet?: DietType;
  vegOnly?: boolean;
  jainFriendly?: boolean;
  profileAllergens?: readonly Allergen[];
  requestAllergens?: readonly Allergen[];
  maxPriceInr?: number;
}

export async function searchDishes(pool: Pool, input: SearchDishesInput): Promise<DishDTO[]> {
  const userCtx = await loadUserSafetyContext(pool, input.userId);

  let reqDiet = input.requestDiet;
  if (input.vegOnly === true) {
    reqDiet = resolveEffectiveDiet(reqDiet, 'veg');
  }
  if (input.jainFriendly === true) {
    reqDiet = resolveEffectiveDiet(reqDiet, 'jain');
  }

  const effectiveDiet = resolveEffectiveDiet(
    input.profileDiet ?? userCtx.profileDiet,
    reqDiet
  );
  const excludedAllergens = resolveExcludedAllergens(
    [...userCtx.profileAllergens, ...(input.profileAllergens ?? [])],
    input.requestAllergens ?? []
  );

  const reqMaxPrice = resolveMaxPricePaiseInput(input.maxPricePaise, input.maxPriceInr);
  const effectiveMaxPrice = resolveEffectiveMaxPricePaise(
    userCtx.profileBudgetPaise,
    reqMaxPrice
  );
  const effectiveMaxSpice = resolveEffectiveMaxSpice(
    userCtx.profileMaxSpice,
    input.maxSpice
  );

  const filter: DishFilter = {
    ...(input.restaurantId !== undefined ? { restaurantId: input.restaurantId } : {}),
    ...(effectiveDiet !== undefined ? { diet: effectiveDiet } : {}),
    ...(excludedAllergens.length > 0 ? { excludedAllergens } : {}),
    ...(effectiveMaxPrice !== undefined ? { maxPricePaise: effectiveMaxPrice } : {}),
    ...(input.minSpice !== undefined ? { minSpice: input.minSpice } : {}),
    ...(effectiveMaxSpice !== undefined ? { maxSpice: effectiveMaxSpice } : {}),
    ...(input.maxPrepMinutes !== undefined ? { maxPrepMinutes: input.maxPrepMinutes } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(input.offset !== undefined ? { offset: input.offset } : {})
  };

  const rows = await findDishes(pool, filter);
  return rows.map(toDishDTO);
}

export async function getRestaurantMenu(
  pool: Pool,
  restaurantId: string,
  input: Omit<SearchDishesInput, 'restaurantId'> & { city?: string; lat?: number; lng?: number; now?: Date } = {}
): Promise<{ restaurant: RestaurantDTO; dishes: DishDTO[] } | null> {
  const row = await findRestaurantById(pool, restaurantId);
  if (!row) {
    return null;
  }

  const userCtx = await loadUserSafetyContext(pool, input.userId);
  if (input.lat !== undefined || input.lng !== undefined) {
    if (input.lat === undefined || input.lng === undefined) {
      throw new CatalogValidationError(400, 'Both lat and lng must be provided together');
    }
    try {
      validateCoordinates({ lat: input.lat, lng: input.lng }, 'destination coordinates');
    } catch (err) {
      throw new CatalogValidationError(
        400,
        err instanceof Error ? err.message : 'Invalid coordinates'
      );
    }
  }
  const location = resolveDeliveryLocation({
    ...(input.lat !== undefined ? { lat: input.lat } : {}),
    ...(input.lng !== undefined ? { lng: input.lng } : {}),
    ...(input.city !== undefined ? { requestedCity: input.city } : {}),
    ...(userCtx.profileDefaultCity !== undefined
      ? { profileCity: userCtx.profileDefaultCity }
      : {}),
    ...(userCtx.defaultAddress !== undefined ? { defaultAddress: userCtx.defaultAddress } : {}),
    requireCoordinates: false
  });
  if (location.unsupportedCity !== undefined) {
    throw new CatalogValidationError(
      400,
      `Unsupported city '${location.unsupportedCity}'. Supported cities: ${SUPPORTED_CITIES.join(', ')}`
    );
  }
  const destinationCoords = location.coordinates;

  const restaurant = toRestaurantDTO(row, input.now ?? new Date(), destinationCoords);
  const dishes = await searchDishes(pool, { ...input, restaurantId });

  return { restaurant, dishes };
}

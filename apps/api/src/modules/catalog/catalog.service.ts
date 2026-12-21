import type { Pool } from 'pg';
import { resolveCityCenter, type Coordinates } from '../../config/cityCenters.js';
import { convertInrToPaiseStrict } from '../../db/seed.js';
import { listAddressesByUserId } from '../addresses/addresses.repo.js';
import { findUserProfileByUserId } from '../auth/auth.repo.js';
import { findDishes, findRestaurantById, findRestaurants } from './catalog.repo.js';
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
import { calculateDeliveryEta, validateCoordinates } from './geo.js';
import { isRestaurantCurrentlyOpen } from './openHours.js';

export class CatalogValidationError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'CatalogValidationError';
  }
}

const DIET_STRICTNESS: Record<DietType, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3
};

/**
 * Ensures individual request diet preferences can never weaken a user's profile diet.
 */
export function resolveEffectiveDiet(
  profileDiet?: DietType,
  requestDiet?: DietType
): DietType | undefined {
  if (profileDiet === undefined) {
    return requestDiet;
  }
  if (requestDiet === undefined) {
    return profileDiet;
  }
  return DIET_STRICTNESS[profileDiet] >= DIET_STRICTNESS[requestDiet]
    ? profileDiet
    : requestDiet;
}

/**
 * Combines profile and request allergen exclusions so profile restrictions are never weakened.
 */
export function resolveExcludedAllergens(
  profileAllergens: readonly Allergen[] = [],
  requestAllergens: readonly Allergen[] = []
): Allergen[] {
  return Array.from(new Set<Allergen>([...profileAllergens, ...requestAllergens]));
}

export function resolveEffectiveMaxSpice(
  profileMaxSpice?: number,
  requestMaxSpice?: number
): number | undefined {
  if (profileMaxSpice === undefined) return requestMaxSpice;
  if (requestMaxSpice === undefined) return profileMaxSpice;
  return Math.min(profileMaxSpice, requestMaxSpice);
}

export function resolveEffectiveMaxPricePaise(
  profileBudgetPaise?: number | null,
  requestMaxPricePaise?: number
): number | undefined {
  if (profileBudgetPaise === undefined || profileBudgetPaise === null) {
    return requestMaxPricePaise;
  }
  if (requestMaxPricePaise === undefined) {
    return profileBudgetPaise;
  }
  return Math.min(profileBudgetPaise, requestMaxPricePaise);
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

export function buildAllergenSafetyNote(allergens: readonly Allergen[] | null): string {
  if (allergens === null) {
    return 'Allergen information unknown (excluded when allergen restrictions are active)';
  }
  if (allergens.length === 0) {
    return 'No listed allergens (not a guarantee of allergen-free preparation)';
  }
  return `Contains listed allergens: ${allergens.join(', ')}`;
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
  defaultAddressCoords?: Coordinates;
  defaultAddressCity?: string;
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

  const defaultAddr = addresses.find((a) => a.is_default) ?? addresses[0];

  return {
    ...(profile ? { profileDiet: profile.diet } : {}),
    profileAllergens: profile ? profile.allergens : [],
    ...(profile?.default_city ? { profileDefaultCity: profile.default_city } : {}),
    ...(profile ? { profileBudgetPaise: profile.default_budget_paise } : {}),
    ...(profile ? { profileMaxSpice: profile.max_spice_level } : {}),
    ...(defaultAddr
      ? {
          defaultAddressCoords: { lat: defaultAddr.lat, lng: defaultAddr.lng },
          defaultAddressCity: defaultAddr.city
        }
      : {})
  };
}

function resolveDestinationCoordinates(options: {
  lat?: number;
  lng?: number;
  requestedCity?: string;
  userCtx: UserSafetyContext;
  requireCoordinates: boolean;
}): Coordinates | undefined {
  if (options.lat !== undefined || options.lng !== undefined) {
    if (options.lat === undefined || options.lng === undefined) {
      throw new CatalogValidationError(400, 'Both lat and lng must be provided together');
    }
    const coords = { lat: options.lat, lng: options.lng };
    try {
      validateCoordinates(coords, 'destination coordinates');
    } catch (err) {
      throw new CatalogValidationError(400, err instanceof Error ? err.message : 'Invalid coordinates');
    }
    return coords;
  }

  if (options.userCtx.defaultAddressCoords) {
    const matchesRequestedCity =
      !options.requestedCity ||
      options.userCtx.defaultAddressCity?.toLowerCase() === options.requestedCity.trim().toLowerCase();
    if (matchesRequestedCity) {
      return options.userCtx.defaultAddressCoords;
    }
  }

  const cityForFallback = options.requestedCity ?? options.userCtx.profileDefaultCity;
  if (cityForFallback !== undefined) {
    const center = resolveCityCenter(cityForFallback);
    if (!center) {
      throw new CatalogValidationError(
        400,
        `Unsupported city '${cityForFallback}'. Supported cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune`
      );
    }
    return center;
  }

  if (options.requireCoordinates) {
    throw new CatalogValidationError(
      400,
      'Destination coordinates (lat/lng), a saved default address, or a supported city is required for ETA calculation'
    );
  }

  return undefined;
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

export async function searchRestaurants(
  pool: Pool,
  input: SearchRestaurantsInput = {}
): Promise<RestaurantDTO[]> {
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

  const effectiveCity = input.city ?? userCtx.profileDefaultCity;
  const needsEta = input.maxEtaMinutes !== undefined || input.sortBy === 'eta';

  const destinationCoords = resolveDestinationCoordinates({
    ...(input.lat !== undefined ? { lat: input.lat } : {}),
    ...(input.lng !== undefined ? { lng: input.lng } : {}),
    ...(effectiveCity !== undefined ? { requestedCity: effectiveCity } : {}),
    userCtx,
    requireCoordinates: needsEta
  });

  // Validate unsupported city explicitly even when ETA wasn't requested if city was given
  if (effectiveCity !== undefined && !resolveCityCenter(effectiveCity)) {
    throw new CatalogValidationError(
      400,
      `Unsupported city '${effectiveCity}'. Supported cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune`
    );
  }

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

  return results.slice(offset, offset + limit);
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
  input: Omit<SearchDishesInput, 'restaurantId'> & { lat?: number; lng?: number; now?: Date } = {}
): Promise<{ restaurant: RestaurantDTO; dishes: DishDTO[] } | null> {
  const row = await findRestaurantById(pool, restaurantId);
  if (!row) {
    return null;
  }

  const userCtx = await loadUserSafetyContext(pool, input.userId);
  const destinationCoords = resolveDestinationCoordinates({
    ...(input.lat !== undefined ? { lat: input.lat } : {}),
    ...(input.lng !== undefined ? { lng: input.lng } : {}),
    requestedCity: row.city,
    userCtx,
    requireCoordinates: false
  });

  const restaurant = toRestaurantDTO(row, input.now ?? new Date(), destinationCoords);
  const dishes = await searchDishes(pool, { ...input, restaurantId });

  return { restaurant, dishes };
}

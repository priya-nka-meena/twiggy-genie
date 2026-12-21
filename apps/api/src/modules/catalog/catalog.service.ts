import type { Pool } from 'pg';
import { findDishes, findRestaurantById, findRestaurants } from './catalog.repo.js';
import type {
  Allergen,
  DietType,
  DishDTO,
  DishFilter,
  DishRow,
  RestaurantDTO,
  RestaurantFilter,
  RestaurantRow
} from './catalog.types.js';
import { isRestaurantCurrentlyOpen } from './openHours.js';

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

/**
 * Display-only INR conversion from canonical integer paise.
 */
export function paiseToInrDisplay(pricePaise: number): number {
  return Number((pricePaise / 100).toFixed(2));
}

export function toRestaurantDTO(row: RestaurantRow, now: Date = new Date()): RestaurantDTO {
  return {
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
    price_paise: row.price_paise,
    price_inr: paiseToInrDisplay(row.price_paise),
    prep_minutes: row.prep_minutes,
    rating: Number(row.rating)
  };
}

export async function listRestaurants(
  pool: Pool,
  filter: RestaurantFilter = {},
  now: Date = new Date()
): Promise<RestaurantDTO[]> {
  const rows = await findRestaurants(pool, filter);
  return rows.map((row) => toRestaurantDTO(row, now));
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
  profileDiet?: DietType;
  requestDiet?: DietType;
  profileAllergens?: readonly Allergen[];
  requestAllergens?: readonly Allergen[];
}

export async function searchDishes(pool: Pool, input: SearchDishesInput): Promise<DishDTO[]> {
  const effectiveDiet = resolveEffectiveDiet(input.profileDiet, input.requestDiet);
  const excludedAllergens = resolveExcludedAllergens(
    input.profileAllergens,
    input.requestAllergens
  );

  const filter: DishFilter = {
    ...(input.restaurantId !== undefined ? { restaurantId: input.restaurantId } : {}),
    ...(effectiveDiet !== undefined ? { diet: effectiveDiet } : {}),
    ...(excludedAllergens.length > 0 ? { excludedAllergens } : {}),
    ...(input.maxPricePaise !== undefined ? { maxPricePaise: input.maxPricePaise } : {}),
    ...(input.minSpice !== undefined ? { minSpice: input.minSpice } : {}),
    ...(input.maxSpice !== undefined ? { maxSpice: input.maxSpice } : {}),
    ...(input.maxPrepMinutes !== undefined ? { maxPrepMinutes: input.maxPrepMinutes } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(input.offset !== undefined ? { offset: input.offset } : {})
  };

  const rows = await findDishes(pool, filter);
  return rows.map(toDishDTO);
}

import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listAddressesByUserId, type UserAddressRow } from '../src/modules/addresses/addresses.repo.js';
import { findUserProfileByUserId, type UserProfileRow } from '../src/modules/auth/auth.repo.js';
import { findDishes, findRestaurantById, findRestaurants } from '../src/modules/catalog/catalog.repo.js';
import { getRestaurantMenu, searchRestaurants } from '../src/modules/catalog/catalog.service.js';
import { haversineDistanceKm } from '../src/modules/catalog/geo.js';
import type { RestaurantRow } from '../src/modules/catalog/catalog.types.js';

vi.mock('../src/modules/catalog/catalog.repo.js', () => ({
  findDishes: vi.fn(),
  findRestaurantById: vi.fn(),
  findRestaurants: vi.fn()
}));

vi.mock('../src/modules/auth/auth.repo.js', () => ({
  findUserProfileByUserId: vi.fn()
}));

vi.mock('../src/modules/addresses/addresses.repo.js', () => ({
  listAddressesByUserId: vi.fn()
}));

const pool = {} as Pool;

const restaurant: RestaurantRow = {
  id: 'R068',
  name: 'Masala Cafe 68',
  city: 'Mumbai',
  cuisine: 'Biryani',
  description: 'Biryani favourites in Mumbai, cooked fresh.',
  lat: 19.001,
  lng: 72.92769,
  rating: 4.6,
  open_hours: '10:00-23:00',
  is_open: true,
  price_band: 1,
  min_dish_price_paise: 10000,
  min_prep_minutes: 15
};

const delhiRestaurant: RestaurantRow = {
  id: 'R003',
  name: 'Royal Point 3',
  city: 'Delhi',
  cuisine: 'Chinese',
  description: 'Chinese favourites in Delhi, cooked fresh.',
  lat: 28.5804,
  lng: 77.20297,
  rating: 4.2,
  open_hours: '10:00-23:00',
  is_open: true,
  price_band: 1,
  min_dish_price_paise: 10000,
  min_prep_minutes: 15
};

const delhiAddress: UserAddressRow = {
  id: 'addr-1',
  user_id: 'user-1',
  label: 'Home',
  address_line: '1 Delhi Address',
  city: 'Delhi',
  lat: 28.6139,
  lng: 77.209,
  is_default: true,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  updated_at: new Date('2026-01-01T00:00:00.000Z')
};

const profile: UserProfileRow = {
  user_id: 'user-1',
  diet: null,
  allergens: [],
  default_city: 'Delhi',
  default_budget_paise: null,
  max_spice_level: null,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  updated_at: new Date('2026-01-01T00:00:00.000Z')
};

describe('catalog menu distance location consistency', () => {
  beforeEach(() => {
    vi.mocked(findRestaurants).mockResolvedValue([restaurant]);
    vi.mocked(findRestaurantById).mockResolvedValue(restaurant);
    vi.mocked(findDishes).mockResolvedValue([]);
    vi.mocked(findUserProfileByUserId).mockResolvedValue(profile);
    vi.mocked(listAddressesByUserId).mockResolvedValue([]);
  });

  it('uses the same requested city for search and menu distance', async () => {
    const search = await searchRestaurants(pool, {
      userId: 'user-1',
      city: 'Mumbai',
      includeClosed: true,
      limit: 10
    });
    const menu = await getRestaurantMenu(pool, 'R068', {
      userId: 'user-1',
      city: 'Mumbai'
    });

    expect(search.restaurants).toHaveLength(1);
    expect(menu).not.toBeNull();

    const searchDistance = search.restaurants[0]?.distance_km;
    const menuDistance = menu?.restaurant.distance_km;

    expect(searchDistance).toBeDefined();
    expect(menuDistance).toBe(searchDistance);
    expect(searchDistance).toBeCloseTo(9.86, 2);
    expect(menuDistance).toBeCloseTo(9.86, 2);
  });

  it('uses the saved default address for near-me search without explicit coordinates', async () => {
    vi.mocked(findRestaurants).mockResolvedValue([delhiRestaurant]);
    vi.mocked(findUserProfileByUserId).mockResolvedValue({ ...profile, default_city: null });
    vi.mocked(listAddressesByUserId).mockResolvedValue([delhiAddress]);

    const result = await searchRestaurants(pool, {
      userId: 'user-1',
      includeClosed: true,
      limit: 10
    });

    expect(result.location.source).toBe('default_address');
    expect(result.location.city).toBe('Delhi');
    expect(result.restaurants).toHaveLength(1);

    const expectedKm = Number(
      haversineDistanceKm(
        { lat: delhiAddress.lat, lng: delhiAddress.lng },
        { lat: delhiRestaurant.lat, lng: delhiRestaurant.lng }
      ).toFixed(2)
    );
    expect(result.restaurants[0]?.distance_km).toBeCloseTo(expectedKm, 2);

    const calls = vi.mocked(findRestaurants).mock.calls;
    const filter = calls[calls.length - 1]?.[1];
    expect(filter?.city).toBe('Delhi');
  });
});

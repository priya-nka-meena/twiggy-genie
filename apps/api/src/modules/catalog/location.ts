import {
  CITY_ALIASES,
  resolveCityCenter,
  SUPPORTED_CITY_CENTERS,
  type Coordinates
} from '../../config/cityCenters.js';

export type DeliveryLocationSource =
  | 'explicit_coordinates'
  | 'explicit_city'
  | 'default_address'
  | 'profile_city';

export interface DeliveryLocationAddress {
  lat: number;
  lng: number;
  city: string;
}

export interface DeliveryLocation {
  coordinates: Coordinates | undefined;
  city: string | undefined;
  source: DeliveryLocationSource | undefined;
  unsupportedCity: string | undefined;
  locationRequired: boolean;
}

export interface ResolveDeliveryLocationOptions {
  lat?: number;
  lng?: number;
  requestedCity?: string;
  profileCity?: string;
  defaultAddress?: DeliveryLocationAddress;
  requireCoordinates?: boolean;
}

function canonicalCityKey(city: string): string {
  const trimmed = city.trim().toLowerCase();
  return CITY_ALIASES[trimmed] ?? trimmed;
}

function supportedCityName(city: string): string | undefined {
  const key = canonicalCityKey(city);
  if (!(key in SUPPORTED_CITY_CENTERS)) {
    return undefined;
  }
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function citiesMatch(left: string, right: string): boolean {
  return canonicalCityKey(left) === canonicalCityKey(right);
}

function emptyLocation(requireCoordinates: boolean): DeliveryLocation {
  return {
    coordinates: undefined,
    city: undefined,
    source: undefined,
    unsupportedCity: undefined,
    locationRequired: requireCoordinates
  };
}

/**
 * Resolve the customer's delivery location using a strict precedence:
 * explicit coordinates > explicit city > saved default address > profile city.
 *
 * The function never invents a city and never falls back to the restaurant's
 * own coordinates. When `requireCoordinates` is true and no destination can be
 * resolved, `locationRequired` is set so callers can return a clear error.
 */
export function resolveDeliveryLocation(
  options: ResolveDeliveryLocationOptions
): DeliveryLocation {
  const requireCoordinates = options.requireCoordinates === true;
  const { lat, lng, requestedCity, profileCity, defaultAddress } = options;

  if (lat !== undefined || lng !== undefined) {
    if (lat === undefined || lng === undefined) {
      throw new Error('Both lat and lng must be provided together');
    }
    const coordinates = { lat, lng };
    if (requestedCity !== undefined) {
      const supported = supportedCityName(requestedCity);
      if (supported === undefined) {
        return {
          coordinates,
          city: undefined,
          source: 'explicit_coordinates',
          unsupportedCity: requestedCity.trim(),
          locationRequired: false
        };
      }
      return {
        coordinates,
        city: supported,
        source: 'explicit_coordinates',
        unsupportedCity: undefined,
        locationRequired: false
      };
    }
    return {
      coordinates,
      city: undefined,
      source: 'explicit_coordinates',
      unsupportedCity: undefined,
      locationRequired: false
    };
  }

  if (requestedCity !== undefined) {
    const supported = supportedCityName(requestedCity);
    if (supported === undefined) {
      return {
        coordinates: undefined,
        city: undefined,
        source: undefined,
        unsupportedCity: requestedCity.trim(),
        locationRequired: requireCoordinates
      };
    }

    if (defaultAddress !== undefined && citiesMatch(defaultAddress.city, requestedCity)) {
      return {
        coordinates: { lat: defaultAddress.lat, lng: defaultAddress.lng },
        city: supported,
        source: 'default_address',
        unsupportedCity: undefined,
        locationRequired: false
      };
    }

    const center = resolveCityCenter(supported);
    if (center === null) {
      return emptyLocation(requireCoordinates);
    }
    return {
      coordinates: center,
      city: supported,
      source: 'explicit_city',
      unsupportedCity: undefined,
      locationRequired: false
    };
  }

  if (defaultAddress !== undefined) {
    const addressCity = supportedCityName(defaultAddress.city);
    return {
      coordinates: { lat: defaultAddress.lat, lng: defaultAddress.lng },
      city: addressCity,
      source: 'default_address',
      unsupportedCity: undefined,
      locationRequired: false
    };
  }

  if (profileCity !== undefined) {
    const supported = supportedCityName(profileCity);
    if (supported !== undefined) {
      const center = resolveCityCenter(supported);
      if (center !== null) {
        return {
          coordinates: center,
          city: supported,
          source: 'profile_city',
          unsupportedCity: undefined,
          locationRequired: false
        };
      }
    }
  }

  return emptyLocation(requireCoordinates);
}

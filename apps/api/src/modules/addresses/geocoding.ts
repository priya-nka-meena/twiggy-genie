import { CITY_ALIASES } from '../../config/cityCenters.js';
import type { AppEnv } from '../../config/env.js';

export interface GeocodeInput {
  address_line: string;
  city: string;
}

export interface GeocodeResult {
  lat: number;
  lng: number;
  formatted_address: string;
  city: string;
}

export interface AddressGeocoder {
  geocode(input: GeocodeInput): Promise<GeocodeResult>;
}

export class AddressGeocodingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'AddressGeocodingError';
  }
}

function normalizeCity(city: string): string {
  const key = city.trim().toLowerCase();
  return CITY_ALIASES[key] ?? key;
}

function cityMatches(requestedCity: string, result: Record<string, unknown>): boolean {
  const requested = normalizeCity(requestedCity);
  const address = result.address;
  if (address && typeof address === 'object') {
    const fields = address as Record<string, unknown>;
    for (const key of [
      'city',
      'town',
      'village',
      'county',
      'state_district',
      'district',
      'city_district',
      'suburb',
      'neighbourhood',
      'quarter',
      'state'
    ]) {
      const value = fields[key];
      if (typeof value === 'string' && normalizeCity(value) === requested) {
        return true;
      }
    }
    const countryCode = fields.country_code;
    if (typeof countryCode === 'string' && countryCode.toLowerCase() !== 'in') {
      return false;
    }
  }
  const displayName = result.display_name;
  return typeof displayName === 'string' && displayName.toLowerCase().includes(requested);
}

function validCoordinates(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function createNominatimGeocoder(
  env: AppEnv,
  fetchImpl: typeof fetch = fetch
): AddressGeocoder {
  const baseUrl = env.GEOCODING_BASE_URL.replace(/\/+$/, '');
  const userAgent = env.GEOCODING_USER_AGENT;
  const timeoutMs = env.GEOCODING_TIMEOUT_MS;

  return {
    async geocode(input: GeocodeInput): Promise<GeocodeResult> {
      const query = `${input.address_line}, ${input.city}, India`;
      const url = new URL(`${baseUrl}/search`);
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('addressdetails', '1');
      url.searchParams.set('limit', '3');
      url.searchParams.set('countrycodes', 'in');
      url.searchParams.set('q', query);

      let response: Response;
      try {
        response = await fetchImpl(url.toString(), {
          method: 'GET',
          headers: {
            accept: 'application/json',
            'user-agent': userAgent
          },
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch {
        throw new AddressGeocodingError(
          'GEOCODING_UNAVAILABLE',
          'Address lookup is temporarily unavailable',
          502
        );
      }

      if (!response.ok) {
        throw new AddressGeocodingError(
          'GEOCODING_UNAVAILABLE',
          'Address lookup is temporarily unavailable',
          502
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new AddressGeocodingError(
          'GEOCODING_UNAVAILABLE',
          'Address lookup returned an invalid response',
          502
        );
      }

      if (!Array.isArray(payload) || payload.length === 0) {
        throw new AddressGeocodingError(
          'ADDRESS_NOT_FOUND',
          'We could not locate that address. Please check the address and city.',
          422
        );
      }

      for (const item of payload) {
        if (!item || typeof item !== 'object') {
          continue;
        }
        const result = item as Record<string, unknown>;
        const lat = Number(result.lat);
        const lng = Number(result.lon ?? result.lng);
        if (!validCoordinates(lat, lng) || !cityMatches(input.city, result)) {
          continue;
        }
        const displayName = result.display_name;
        return {
          lat,
          lng,
          formatted_address: typeof displayName === 'string' ? displayName : query,
          city: input.city.trim()
        };
      }

      throw new AddressGeocodingError(
        'ADDRESS_NOT_FOUND',
        'We could not locate that address. Please check the address and city.',
        422
      );
    }
  };
}

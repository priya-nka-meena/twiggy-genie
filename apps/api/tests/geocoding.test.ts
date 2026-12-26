import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { createNominatimGeocoder } from '../src/modules/addresses/geocoding.js';

function nominatimResponse(results: unknown[]): Response {
  return new Response(JSON.stringify(results), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}

describe('createNominatimGeocoder', () => {
  it('returns provider coordinates for a matching city', async () => {
    const fetchImpl = (async () =>
      nominatimResponse([
        {
          lat: '12.9352',
          lon: '77.6245',
          display_name: '1 Residency Road, Bengaluru, India',
          address: { city: 'Bengaluru', country_code: 'in' }
        }
      ])) as typeof fetch;

    const geocoder = createNominatimGeocoder(loadEnv(), fetchImpl);
    const result = await geocoder.geocode({ address_line: '1 Residency Road', city: 'Bengaluru' });

    expect(result.lat).toBe(12.9352);
    expect(result.lng).toBe(77.6245);
    expect(result.formatted_address).toContain('Bengaluru');
  });

  it('rejects results outside the requested city', async () => {
    const fetchImpl = (async () =>
      nominatimResponse([
        {
          lat: '19.076',
          lon: '72.8777',
          display_name: 'Marine Drive, Mumbai, India',
          address: { city: 'Mumbai', country_code: 'in' }
        }
      ])) as typeof fetch;

    const geocoder = createNominatimGeocoder(loadEnv(), fetchImpl);
    await expect(
      geocoder.geocode({ address_line: 'Marine Drive', city: 'Bengaluru' })
    ).rejects.toMatchObject({ code: 'ADDRESS_NOT_FOUND', statusCode: 422 });
  });

  it('rejects empty provider results', async () => {
    const fetchImpl = (async () => nominatimResponse([])) as typeof fetch;
    const geocoder = createNominatimGeocoder(loadEnv(), fetchImpl);

    await expect(
      geocoder.geocode({ address_line: 'Nowhere', city: 'Pune' })
    ).rejects.toMatchObject({ code: 'ADDRESS_NOT_FOUND' });
  });
});

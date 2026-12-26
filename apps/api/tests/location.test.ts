import { describe, expect, it } from 'vitest';
import { resolveDeliveryLocation } from '../src/modules/catalog/location.js';

const BANGALURU_CENTER = { lat: 12.9716, lng: 77.5946 };
const MUMBAI_CENTER = { lat: 19.076, lng: 72.8777 };

describe('resolveDeliveryLocation', () => {
  it('prefers explicit coordinates and does not require a city', () => {
    const result = resolveDeliveryLocation({
      lat: 13.0,
      lng: 77.6,
      requestedCity: 'Bengaluru',
      requireCoordinates: true
    });
    expect(result.coordinates).toEqual({ lat: 13.0, lng: 77.6 });
    expect(result.city).toBe('Bengaluru');
    expect(result.source).toBe('explicit_coordinates');
    expect(result.locationRequired).toBe(false);
  });

  it('rejects a lone latitude or longitude', () => {
    expect(() => resolveDeliveryLocation({ lat: 13.0 })).toThrow(/Both lat and lng/);
    expect(() => resolveDeliveryLocation({ lng: 77.6 })).toThrow(/Both lat and lng/);
  });

  it('uses the city centre for an explicit supported city', () => {
    const result = resolveDeliveryLocation({ requestedCity: 'bangalore' });
    expect(result.coordinates).toEqual(BANGALURU_CENTER);
    expect(result.city).toBe('Bengaluru');
    expect(result.source).toBe('explicit_city');
    expect(result.unsupportedCity).toBeUndefined();
  });

  it('uses the saved default address when it matches the explicit city', () => {
    const result = resolveDeliveryLocation({
      requestedCity: 'Bengaluru',
      defaultAddress: { lat: 13.02, lng: 77.59, city: 'Bangalore' }
    });
    expect(result.coordinates).toEqual({ lat: 13.02, lng: 77.59 });
    expect(result.city).toBe('Bengaluru');
    expect(result.source).toBe('default_address');
  });

  it('respects an explicit different city instead of the saved address city', () => {
    const result = resolveDeliveryLocation({
      requestedCity: 'Mumbai',
      defaultAddress: { lat: 13.02, lng: 77.59, city: 'Bengaluru' }
    });
    expect(result.coordinates).toEqual(MUMBAI_CENTER);
    expect(result.city).toBe('Mumbai');
    expect(result.source).toBe('explicit_city');
  });

  it('reports unsupported explicit cities without inventing a fallback', () => {
    const result = resolveDeliveryLocation({
      requestedCity: 'Kolkata',
      requireCoordinates: true
    });
    expect(result.unsupportedCity).toBe('Kolkata');
    expect(result.coordinates).toBeUndefined();
    expect(result.locationRequired).toBe(true);
  });

  it('uses the saved default address when no city is requested', () => {
    const result = resolveDeliveryLocation({
      defaultAddress: { lat: 13.02, lng: 77.59, city: 'Bengaluru' },
      profileCity: 'Mumbai'
    });
    expect(result.coordinates).toEqual({ lat: 13.02, lng: 77.59 });
    expect(result.city).toBe('Bengaluru');
    expect(result.source).toBe('default_address');
  });

  it('uses the supported profile city centre when there is no address', () => {
    const result = resolveDeliveryLocation({ profileCity: 'hyderabad' });
    expect(result.coordinates).toEqual({ lat: 17.385, lng: 78.4867 });
    expect(result.city).toBe('Hyderabad');
    expect(result.source).toBe('profile_city');
  });

  it('ignores an unsupported profile city and requires location for ETA', () => {
    const result = resolveDeliveryLocation({
      profileCity: 'Kolkata',
      requireCoordinates: true
    });
    expect(result.coordinates).toBeUndefined();
    expect(result.city).toBeUndefined();
    expect(result.locationRequired).toBe(true);
  });

  it('returns unresolved location when neither address nor city exists', () => {
    const result = resolveDeliveryLocation({ requireCoordinates: true });
    expect(result.coordinates).toBeUndefined();
    expect(result.locationRequired).toBe(true);

    const optional = resolveDeliveryLocation({});
    expect(optional.locationRequired).toBe(false);
  });
});

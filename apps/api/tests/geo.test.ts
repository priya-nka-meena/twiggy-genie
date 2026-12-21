import { describe, expect, it } from 'vitest';
import { resolveCityCenter, SUPPORTED_CITIES } from '../src/config/cityCenters.js';
import {
  calculateDeliveryEta,
  estimateTravelMinutes,
  haversineDistanceKm,
  URBAN_DELIVERY_SPEED_KMH
} from '../src/modules/catalog/geo.js';

describe('Haversine distance, ETA & city-centre fallback', () => {
  it('returns 0 km for identical coordinates', () => {
    const point = { lat: 12.9716, lng: 77.5946 };
    expect(haversineDistanceKm(point, point)).toBe(0);
    expect(estimateTravelMinutes(0)).toBe(0);
  });

  it('computes accurate Haversine distances for known coordinate pairs', () => {
    const bengaluru = { lat: 12.9716, lng: 77.5946 };
    const mumbai = { lat: 19.076, lng: 72.8777 };
    const intercityKm = haversineDistanceKm(bengaluru, mumbai);
    expect(intercityKm).toBeGreaterThan(830);
    expect(intercityKm).toBeLessThan(860);

    const r001 = { lat: 13.04221, lng: 77.61355 };
    const localKm = haversineDistanceKm(r001, bengaluru);
    expect(localKm).toBeGreaterThan(7);
    expect(localKm).toBeLessThan(9);
  });

  it('rejects invalid coordinates', () => {
    expect(() => haversineDistanceKm({ lat: 91, lng: 77 }, { lat: 12, lng: 77 })).toThrow();
    expect(() => haversineDistanceKm({ lat: 12, lng: -181 }, { lat: 12, lng: 77 })).toThrow();
    expect(() => haversineDistanceKm({ lat: Number.NaN, lng: 77 }, { lat: 12, lng: 77 })).toThrow();
  });

  it('includes both preparation time and travel time in delivery ETA', () => {
    const restaurant = { lat: 13.04221, lng: 77.61355 };
    const dest = { lat: 12.9716, lng: 77.5946 };
    const eta = calculateDeliveryEta(15, restaurant, dest, URBAN_DELIVERY_SPEED_KMH);

    expect(eta.prep_minutes).toBe(15);
    expect(eta.travel_minutes).toBeGreaterThan(15);
    expect(eta.eta_minutes).toBe(eta.prep_minutes + eta.travel_minutes);
  });

  it('resolves city-centre fallback for all six supported cities and returns null for unsupported', () => {
    for (const city of SUPPORTED_CITIES) {
      const center = resolveCityCenter(city.toLowerCase());
      expect(center).not.toBeNull();
      expect(center!.lat).toBeGreaterThan(8);
      expect(center!.lng).toBeGreaterThan(70);
    }
    expect(resolveCityCenter('Kolkata')).toBeNull();
    expect(resolveCityCenter('')).toBeNull();
  });
});

import type { Coordinates } from '../../config/cityCenters.js';

export const EARTH_RADIUS_KM = 6371;

/**
 * Deterministic urban two-wheeler delivery speed assumption (24 km/h = 0.4 km/min).
 * No real-time traffic data is invented.
 */
export const URBAN_DELIVERY_SPEED_KMH = 24;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function validateCoordinates(coords: Coordinates, label = 'coordinates'): void {
  if (
    !Number.isFinite(coords.lat) ||
    !Number.isFinite(coords.lng) ||
    coords.lat < -90 ||
    coords.lat > 90 ||
    coords.lng < -180 ||
    coords.lng > 180
  ) {
    throw new Error(`Invalid ${label}: lat=${String(coords.lat)}, lng=${String(coords.lng)}`);
  }
}

export function haversineDistanceKm(from: Coordinates, to: Coordinates): number {
  validateCoordinates(from, 'origin coordinates');
  validateCoordinates(to, 'destination coordinates');

  if (from.lat === to.lat && from.lng === to.lng) {
    return 0;
  }

  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);

  const a = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));

  return EARTH_RADIUS_KM * c;
}

export function estimateTravelMinutes(
  distanceKm: number,
  speedKmh: number = URBAN_DELIVERY_SPEED_KMH
): number {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new Error(`Invalid distanceKm: ${String(distanceKm)}`);
  }
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new Error(`Invalid speedKmh: ${String(speedKmh)}`);
  }
  if (distanceKm === 0) {
    return 0;
  }
  return Math.round((distanceKm / speedKmh) * 60);
}

export interface DeliveryEtaEstimate {
  distance_km: number;
  travel_minutes: number;
  prep_minutes: number;
  eta_minutes: number;
}

export function calculateDeliveryEta(
  prepMinutes: number,
  restaurantCoords: Coordinates,
  destinationCoords: Coordinates,
  speedKmh: number = URBAN_DELIVERY_SPEED_KMH
): DeliveryEtaEstimate {
  if (!Number.isInteger(prepMinutes) || prepMinutes < 0) {
    throw new Error(`Invalid prepMinutes: ${String(prepMinutes)}`);
  }

  const rawDistanceKm = haversineDistanceKm(restaurantCoords, destinationCoords);
  const distanceKm = Number(rawDistanceKm.toFixed(2));
  const travelMinutes = estimateTravelMinutes(rawDistanceKm, speedKmh);

  return {
    distance_km: distanceKm,
    travel_minutes: travelMinutes,
    prep_minutes: prepMinutes,
    eta_minutes: prepMinutes + travelMinutes
  };
}

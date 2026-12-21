export interface Coordinates {
  lat: number;
  lng: number;
}

/**
 * Deterministic city-centre fallback coordinates for the 6 supported competition cities.
 * Used only when a user/evaluation profile specifies a city without street-level coordinates.
 */
export const SUPPORTED_CITY_CENTERS: Readonly<Record<string, Coordinates>> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 }
};

export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune'
] as const;

export function resolveCityCenter(city: string): Coordinates | null {
  const key = city.trim().toLowerCase();
  return SUPPORTED_CITY_CENTERS[key] ?? null;
}

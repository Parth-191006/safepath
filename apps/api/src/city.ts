import type { Bbox } from './bbox';
import type { LatLon } from './geo';

export interface City {
  id: string;
  name: string;
  state: string;
  country: string;
  /** IANA zone used to decide day / evening / late night. */
  timeZone: string;
  /** Projection origin for spatial indexing; also the map's initial centre. */
  center: LatLon;
  /** Ingestion extent. Deliberately a little wider than the municipal boundary. */
  bbox: Bbox;
}

/**
 * Pilot city presets. Default is Nashik (env SAFEPATH_CITY). Add a preset here
 * to run SafePath in another city — nothing else in the engine is city-specific.
 */
export const CITY_PRESETS: Record<string, City> = {
  nashik: {
    id: 'nashik',
    name: 'Nashik',
    state: 'Maharashtra',
    country: 'India',
    timeZone: 'Asia/Kolkata',
    center: { lat: 19.9975, lon: 73.7898 },
    bbox: { south: 19.93, west: 73.72, north: 20.06, east: 73.87 },
  },
};

export function loadCity(id: string = process.env.SAFEPATH_CITY ?? 'nashik'): City {
  const city = CITY_PRESETS[id.trim().toLowerCase()];
  if (!city) {
    throw new Error(
      `Unknown city "${id}". Known cities: ${Object.keys(CITY_PRESETS).join(', ')}. Add a preset in apps/api/src/city.ts.`,
    );
  }
  return city;
}

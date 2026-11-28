/**
 * Geometry helpers. All distances are metres.
 *
 * For a city-scale graph we use an equirectangular projection around a local
 * reference point: ~0.1% error over a few kilometres, and much cheaper than
 * repeating full great-circle maths for every candidate in a spatial query.
 */

export interface LatLon {
  lat: number;
  lon: number;
}

export interface LineSegment {
  a: LatLon;
  b: LatLon;
}

const EARTH_RADIUS_METERS = 6_371_008.8;
const METERS_PER_DEGREE_LAT = 110_574;

export function haversineMeters(a: LatLon, b: LatLon): number {
  const toRad = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Metres east/north of `origin`. Accurate enough inside one city. */
export function project(point: LatLon, origin: LatLon): { x: number; y: number } {
  const metersPerDegreeLon = 111_320 * Math.cos((origin.lat * Math.PI) / 180);
  return {
    x: (point.lon - origin.lon) * metersPerDegreeLon,
    y: (point.lat - origin.lat) * METERS_PER_DEGREE_LAT,
  };
}

export function interpolate(a: LatLon, b: LatLon, t: number): LatLon {
  return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
}

export function lineLengthMeters(coords: LatLon[]): number {
  let total = 0;
  for (let index = 1; index < coords.length; index += 1) {
    total += haversineMeters(coords[index - 1]!, coords[index]!);
  }
  return total;
}

/** Point at half the line's length (not the average of its vertices). */
export function midpointOfLine(coords: LatLon[]): LatLon {
  if (coords.length === 0) throw new Error('midpointOfLine needs at least one coordinate');
  const half = lineLengthMeters(coords) / 2;
  let travelled = 0;
  for (let index = 1; index < coords.length; index += 1) {
    const from = coords[index - 1]!;
    const to = coords[index]!;
    const segmentLength = haversineMeters(from, to);
    if (segmentLength === 0) continue;
    if (travelled + segmentLength >= half) return interpolate(from, to, (half - travelled) / segmentLength);
    travelled += segmentLength;
  }
  return coords[coords.length - 1]!;
}

/**
 * Split a polyline into chunks of at most `maxLengthMeters`, cutting mid-segment
 * when needed. Used to turn OSM ways (often 1–5 km) into scorable ~75 m segments.
 */
export function splitLine(coords: LatLon[], maxLengthMeters: number): LatLon[][] {
  if (coords.length < 2 || maxLengthMeters <= 0) return [];

  const chunks: LatLon[][] = [];
  let current: LatLon[] = [coords[0]!];
  let currentLength = 0;

  for (let index = 1; index < coords.length; index += 1) {
    let from = coords[index - 1]!;
    const to = coords[index]!;
    let remaining = haversineMeters(from, to);

    while (remaining > 0) {
      const room = maxLengthMeters - currentLength;
      if (room <= 1e-6) {
        if (current.length >= 2) chunks.push(current);
        current = [from];
        currentLength = 0;
        continue;
      }
      if (remaining <= room) {
        current.push(to);
        currentLength += remaining;
        remaining = 0;
      } else {
        const cut = interpolate(from, to, room / remaining);
        current.push(cut);
        chunks.push(current);
        current = [cut];
        currentLength = 0;
        from = cut;
        remaining = haversineMeters(from, to);
      }
    }
  }

  if (current.length >= 2) {
    const tailLength = lineLengthMeters(current);
    if (tailLength > 0.5) chunks.push(current);
  }
  return chunks;
}

/** Shortest distance from a point to a line segment (metres). */
export function distancePointToSegmentMeters(point: LatLon, a: LatLon, b: LatLon): number {
  const pa = project(a, point);
  const pb = project(b, point);
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(pa.x, pa.y);
  // The point itself projects to (0,0), so p - a = -pa.
  const t = Math.max(0, Math.min(1, -(pa.x * dx + pa.y * dy) / lengthSq));
  return Math.hypot(pa.x + t * dx, pa.y + t * dy);
}

export function centroidOf(coords: LatLon[]): LatLon {
  if (coords.length === 0) throw new Error('centroidOf needs at least one coordinate');
  const sum = coords.reduce(
    (total, point) => ({ lat: total.lat + point.lat, lon: total.lon + point.lon }),
    { lat: 0, lon: 0 },
  );
  return { lat: sum.lat / coords.length, lon: sum.lon / coords.length };
}

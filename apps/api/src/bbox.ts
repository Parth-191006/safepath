/** Geographic bounding box in degrees. */
export interface Bbox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** "19.93,73.72,20.06,73.87" → bbox. Returns null for anything malformed. */
export function parseBbox(value: string): Bbox | null {
  const parts = value.split(',').map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return null;
  const [south, west, north, east] = parts as [number, number, number, number];
  if (south < -90 || north > 90 || west < -180 || east > 180) return null;
  if (south >= north || west >= east) return null;
  return { south, west, north, east };
}

export function bboxToString(bbox: Bbox): string {
  return `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
}

export function bboxCenter(bbox: Bbox): { lat: number; lon: number } {
  return { lat: (bbox.south + bbox.north) / 2, lon: (bbox.west + bbox.east) / 2 };
}

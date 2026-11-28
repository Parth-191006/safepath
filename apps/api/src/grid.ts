import { project, type LatLon } from './geo';

/**
 * Uniform grid over projected metres, used to keep OSM feature lookups near
 * O(chunks × candidates) instead of O(chunks × all POIs).
 *
 * Items are returned as candidates only — callers must still check the true
 * distance, because a grid cell is a box, not a circle.
 */
export class SpatialGrid<T> {
  private readonly cells = new Map<string, T[]>();
  private readonly origin: LatLon;
  private readonly cellSize: number;

  constructor(origin: LatLon, cellSizeMeters = 200) {
    this.origin = origin;
    this.cellSize = cellSizeMeters;
  }

  insert(point: LatLon, item: T): void {
    const { x, y } = project(point, this.origin);
    this.push(Math.floor(x / this.cellSize), Math.floor(y / this.cellSize), item);
  }

  /** Insert into every cell the bbox touches, so long segments are found near their middle. */
  insertBox(a: LatLon, b: LatLon, item: T): void {
    const pa = project(a, this.origin);
    const pb = project(b, this.origin);
    const minCellX = Math.floor(Math.min(pa.x, pb.x) / this.cellSize);
    const maxCellX = Math.floor(Math.max(pa.x, pb.x) / this.cellSize);
    const minCellY = Math.floor(Math.min(pa.y, pb.y) / this.cellSize);
    const maxCellY = Math.floor(Math.max(pa.y, pb.y) / this.cellSize);
    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
        this.push(cellX, cellY, item);
      }
    }
  }

  query(point: LatLon, radiusMeters: number): T[] {
    const { x, y } = project(point, this.origin);
    const minCellX = Math.floor((x - radiusMeters) / this.cellSize);
    const maxCellX = Math.floor((x + radiusMeters) / this.cellSize);
    const minCellY = Math.floor((y - radiusMeters) / this.cellSize);
    const maxCellY = Math.floor((y + radiusMeters) / this.cellSize);
    const seen = new Set<T>();
    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
        const bucket = this.cells.get(`${cellX}:${cellY}`);
        if (!bucket) continue;
        for (const item of bucket) seen.add(item);
      }
    }
    return [...seen];
  }

  get size(): number {
    let total = 0;
    for (const bucket of this.cells.values()) total += bucket.length;
    return total;
  }

  private push(cellX: number, cellY: number, item: T): void {
    const key = `${cellX}:${cellY}`;
    const bucket = this.cells.get(key);
    if (bucket) bucket.push(item);
    else this.cells.set(key, [item]);
  }
}

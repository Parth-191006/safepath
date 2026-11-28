import type { IncidentSample, SegmentFeatures } from '@safepath/scoring';
import type { City } from '../city';
import type { Database } from '../db/database';
import { SqliteIncidentRepository, type StoredIncident } from '../db/incidents';
import { SqliteSegmentRepository, type StoredSegment } from '../db/segments';
import { haversineMeters, type LatLon } from '../geo';
import { SpatialGrid } from '../grid';

export interface GraphEdge {
  segmentId: string;
  to: string;
  lengthMeters: number;
}

export interface CityGraph {
  adjacency: Map<string, GraphEdge[]>;
  nodes: Map<string, LatLon>;
  nodeGrid: SpatialGrid<string>;
  /** Canonical component root for each node key. */
  componentOf: Map<string, string>;
  /** Node count per component root — used to prefer the main network over islands. */
  componentSize: Map<string, number>;
}

export interface CityNetwork {
  cityId: string;
  ingestedAt: string | null;
  segments: StoredSegment[];
  byId: Map<string, StoredSegment>;
  incidents: StoredIncident[];
  graph: CityGraph;
  /** For mapping an arbitrary route geometry onto scored segments. */
  segmentGrid: SpatialGrid<StoredSegment>;
  incidentGrid: SpatialGrid<StoredIncident>;
}

export const INCIDENT_RADIUS_METERS = 150;
export const MAX_SNAP_METERS = 600;

/**
 * OSM ways in Indian cities frequently cross without sharing a node, so a graph
 * built strictly on node ids fragments into thousands of islands. Merging nodes
 * within 15 m repairs duplicate/offset junctions without bridging real barriers.
 */
export const STITCH_RADIUS_METERS = 15;

/** Graph nodes are shared OSM coordinates; 6 dp ≈ 11 cm, enough to connect chunk cuts exactly. */
export function nodeKeyOf(point: LatLon): string {
  return `${point.lat.toFixed(6)},${point.lon.toFixed(6)}`;
}

class DisjointSet {
  private readonly parent = new Map<string, string>();

  find(key: string): string {
    let root = key;
    while (true) {
      const next = this.parent.get(root);
      if (next === undefined) {
        this.parent.set(root, root);
        return root;
      }
      if (next === root) return root;
      root = next;
    }
  }

  union(a: string, b: string): void {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA !== rootB) this.parent.set(rootA, rootB);
  }
}

export function buildCityNetwork(
  city: City,
  segments: StoredSegment[],
  incidents: StoredIncident[],
  ingestedAt: string | null,
): CityNetwork {
  const byId = new Map<string, StoredSegment>();
  const rawNodes = new Map<string, LatLon>();
  const rawEdges: Array<{ from: string; to: string; segmentId: string; lengthMeters: number }> = [];
  const segmentGrid = new SpatialGrid<StoredSegment>(city.center, 150);

  for (const segment of segments) {
    byId.set(segment.id, segment);
    if (segment.geometry.length < 2) continue;

    const first = segment.geometry[0]!;
    const last = segment.geometry[segment.geometry.length - 1]!;
    const from = nodeKeyOf(first);
    const to = nodeKeyOf(last);
    if (from === to) continue;

    rawNodes.set(from, first);
    rawNodes.set(to, last);
    rawEdges.push({ from, to, segmentId: segment.id, lengthMeters: segment.lengthMeters });
    segmentGrid.insert(first, segment);
    segmentGrid.insert(last, segment);
  }

  // Union nodes that are physically the same junction but carry different coordinates.
  const stitchGrid = new SpatialGrid<string>(city.center, STITCH_RADIUS_METERS * 2);
  for (const [key, point] of rawNodes) stitchGrid.insert(point, key);

  const dsu = new DisjointSet();
  for (const key of rawNodes.keys()) dsu.find(key);
  for (const [key, point] of rawNodes) {
    for (const other of stitchGrid.query(point, STITCH_RADIUS_METERS)) {
      if (other <= key) continue;
      const otherPoint = rawNodes.get(other);
      if (otherPoint && haversineMeters(point, otherPoint) <= STITCH_RADIUS_METERS) dsu.union(key, other);
    }
  }

  const nodes = new Map<string, LatLon>();
  const adjacency = new Map<string, GraphEdge[]>();

  const addEdge = (from: string, to: string, segmentId: string, lengthMeters: number): void => {
    const bucket = adjacency.get(from);
    const edge: GraphEdge = { segmentId, to, lengthMeters };
    if (bucket) bucket.push(edge);
    else adjacency.set(from, [edge]);
  };

  for (const edge of rawEdges) {
    const from = dsu.find(edge.from);
    const to = dsu.find(edge.to);
    // Both endpoints merged into one node: a sub-15 m stub, not usable for routing.
    if (from === to) continue;
    nodes.set(from, rawNodes.get(edge.from)!);
    nodes.set(to, rawNodes.get(edge.to)!);
    // Walking is bidirectional and oneway rules are not modelled — a known approximation.
    addEdge(from, to, edge.segmentId, edge.lengthMeters);
    addEdge(to, from, edge.segmentId, edge.lengthMeters);
  }

  const nodeGrid = new SpatialGrid<string>(city.center, 200);
  for (const [key, point] of nodes) nodeGrid.insert(point, key);

  // Connected components over the finished graph, so snapping can tell a stub from
  // a street that actually leads somewhere.
  const components = new DisjointSet();
  for (const key of nodes.keys()) components.find(key);
  for (const [from, edges] of adjacency) {
    for (const edge of edges) components.union(from, edge.to);
  }

  const componentOf = new Map<string, string>();
  const componentSize = new Map<string, number>();
  for (const key of nodes.keys()) {
    const root = components.find(key);
    componentOf.set(key, root);
    componentSize.set(root, (componentSize.get(root) ?? 0) + 1);
  }

  const incidentGrid = new SpatialGrid<StoredIncident>(city.center, 200);
  for (const incident of incidents) {
    incidentGrid.insert({ lat: incident.lat, lon: incident.lon }, incident);
  }

  return {
    cityId: city.id,
    ingestedAt,
    segments,
    byId,
    incidents,
    graph: { adjacency, nodes, nodeGrid, componentOf, componentSize },
    segmentGrid,
    incidentGrid,
  };
}

/**
 * Engine features for one segment, with incidents joined at request time so time
 * decay is computed against the trip's clock rather than ingest time.
 *
 * City-level rule repeated from ingestion: with zero incidents in the city we
 * return null (no data). With incident data present, an empty list means
 * "nothing recorded within 150 m" and the engine prices that as weak evidence.
 */
export function segmentFeatures(network: CityNetwork, segmentId: string, now: Date): SegmentFeatures {
  const segment = network.byId.get(segmentId);
  if (!segment) throw new Error(`Unknown segment "${segmentId}"`);

  let incidents: IncidentSample[] | null = null;
  if (network.incidents.length > 0) {
    const nearby = network.incidentGrid
      .query(segment.centroid, INCIDENT_RADIUS_METERS)
      .filter(
        (incident) => haversineMeters(segment.centroid, { lat: incident.lat, lon: incident.lon }) <= INCIDENT_RADIUS_METERS,
      );

    incidents = nearby.map((incident) => ({
      severity: incident.severity,
      daysAgo: Math.max(0, Math.round(((now.getTime() - Date.parse(incident.occurredAt)) / 86_400_000) * 10) / 10),
      source: incident.source,
    }));
  }

  return {
    id: segment.id,
    lengthMeters: segment.lengthMeters,
    roadClass: segment.roadClass,
    lit: segment.lit,
    lampDensityPer100m: segment.lampDensityPer100m,
    poiDensityPer100m: segment.poiDensityPer100m,
    openPoiCount: segment.openPoiCount,
    transitStopsNearby: segment.transitStopsNearby,
    incidents,
    darknessReports: segment.darknessReports,
    distanceToMainRoadMeters: segment.distanceToMainRoadMeters,
    isDeadEnd: segment.isDeadEnd,
    nearParkOrConstruction: segment.nearParkOrConstruction,
    nearestSafeSpotMeters: segment.nearestSafeSpotMeters,
  };
}

/**
 * Loads a city's segments/incidents once and keeps the graph in memory until the
 * next ingest. Rebuilding per request would dominate latency on a 42k-segment city.
 */
export class CityNetworkStore {
  private readonly cache = new Map<string, CityNetwork>();

  constructor(private readonly db: Database) {}

  get(city: City): CityNetwork {
    const segments = new SqliteSegmentRepository(this.db);
    const ingestedAt = segments.latestIngest(city.id);
    const cached = this.cache.get(city.id);
    if (cached && cached.ingestedAt === ingestedAt) return cached;

    const rows = segments.listInBbox(city.id, city.bbox, Number.MAX_SAFE_INTEGER);
    const incidents = new SqliteIncidentRepository(this.db).listAll(city.id);
    const network = buildCityNetwork(city, rows, incidents, ingestedAt);
    this.cache.set(city.id, network);
    return network;
  }

  invalidate(cityId?: string): void {
    if (cityId) this.cache.delete(cityId);
    else this.cache.clear();
  }
}

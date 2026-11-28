import {
  AttributionControl,
  GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  type ExpressionSpecification,
  type StyleSpecification,
} from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import type { FeatureCollection, LineString } from 'geojson';
import type { Place, RouteResult } from '../types';

import 'maplibre-gl/dist/maplibre-gl.css';

interface MapViewProps {
  origin: Place | null;
  destination: Place | null;
  routes: RouteResult[];
  selectedRouteId: string | null;
  onMapClick: (point: { lat: number; lon: number }) => void;
}

/**
 * Basemap: OpenStreetMap raster tiles, no API key. Fine for development and a
 * small pilot; production should use a tile provider with a real usage agreement
 * (set VITE_TILE_URL). Vector tiles are the natural upgrade.
 */
const TILE_URL = (import.meta.env.VITE_TILE_URL as string | undefined) ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

const OSM_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: [TILE_URL],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
};

const ROUTE_COLORS: ExpressionSpecification = [
  'match',
  ['get', 'label'],
  'safest',
  '#15803d',
  'balanced',
  '#b45309',
  'fastest',
  '#1d4ed8',
  '#6b7280',
];

const NASHIK_CENTER: [number, number] = [73.7898, 19.9975];

/**
 * Space the routes must avoid so they are never drawn behind the sheet.
 * Measured after layout because the sheet's height depends on its content.
 */
function fitPadding(): { top: number; bottom: number; left: number; right: number } {
  if (window.matchMedia('(min-width: 900px)').matches) {
    return { top: 56, bottom: 56, left: 56, right: 460 };
  }
  const sheetHeight = document.querySelector('.sheet')?.getBoundingClientRect().height;
  const bottom = Math.round(sheetHeight ?? window.innerHeight * 0.52);
  return { top: 72, bottom: bottom + 16, left: 40, right: 40 };
}

interface RouteProperties {
  label: string;
  selected: boolean;
}

function emptyRoutes(): FeatureCollection<LineString, RouteProperties> {
  return { type: 'FeatureCollection', features: [] };
}

function routeFeatures(
  routes: RouteResult[],
  selectedRouteId: string | null,
): FeatureCollection<LineString, RouteProperties> {
  return {
    type: 'FeatureCollection',
    features: routes
      .filter((route) => route.geometry.coordinates.length >= 2)
      .map((route) => ({
        type: 'Feature' as const,
        properties: { label: route.label, selected: route.routeId === selectedRouteId },
        geometry: { type: 'LineString' as const, coordinates: route.geometry.coordinates },
      })),
  };
}

export function MapView({ origin, destination, routes, selectedRouteId, onMapClick }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);
  const clickRef = useRef(onMapClick);
  const [ready, setReady] = useState(false);
  const lastFitRef = useRef('');

  clickRef.current = onMapClick;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new MapLibreMap({
      container: containerRef.current,
      style: OSM_STYLE,
      center: NASHIK_CENTER,
      zoom: 13,
      // Attribution is placed explicitly: the default bottom-right slot ends up
      // underneath the sheet on a phone, and OSM requires it to stay visible.
      attributionControl: false,
    });
    map.addControl(new AttributionControl({ compact: true }), 'bottom-left');
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

    map.on('load', () => {
      map.addSource('routes', { type: 'geojson', data: emptyRoutes() });
      map.addLayer({
        id: 'routes-casing',
        type: 'line',
        source: 'routes',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': 0.9 },
      });
      map.addLayer({
        id: 'routes-line',
        type: 'line',
        source: 'routes',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ROUTE_COLORS,
          'line-width': ['case', ['==', ['get', 'selected'], true], 7, 4.5],
          'line-opacity': ['case', ['==', ['get', 'selected'], true], 1, 0.85],
        },
      });
      setReady(true);
    });

    map.on('click', (event) => {
      clickRef.current({ lat: event.lngLat.lat, lon: event.lngLat.lng });
    });

    mapRef.current = map;
    return () => {
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const source = map.getSource('routes') as GeoJSONSource | undefined;
    source?.setData(routeFeatures(routes, selectedRouteId));
  }, [routes, selectedRouteId, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];

    if (origin) {
      markersRef.current.push(new Marker({ color: '#0f766e' }).setLngLat([origin.lon, origin.lat]).addTo(map));
    }
    if (destination) {
      markersRef.current.push(new Marker({ color: '#be123c' }).setLngLat([destination.lon, destination.lat]).addTo(map));
    }
  }, [origin, destination, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || routes.length === 0) return;

    const key = `${routes.map((route) => route.routeId).join('|')}:${routes[0]?.segments.length ?? 0}`;
    if (key === lastFitRef.current) return;
    lastFitRef.current = key;

    const bounds = new LngLatBounds();
    for (const route of routes) {
      for (const coordinate of route.geometry.coordinates) {
        if (coordinate.length >= 2) bounds.extend([coordinate[0]!, coordinate[1]!]);
      }
    }
    // Wait for the cards to be laid out so the sheet's real height is used.
    const frame = window.requestAnimationFrame(() => {
      if (bounds.isEmpty()) return;
      map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 16, duration: 600 });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [routes, ready]);

  return <div ref={containerRef} className="map" role="application" aria-label="Map of Nashik with route options" />;
}

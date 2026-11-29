import {
  GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  type ExpressionSpecification,
} from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import type { FeatureCollection, LineString } from 'geojson';
import type { Place, RouteResult } from '../types';
import type { Theme } from '../theme';

import 'maplibre-gl/dist/maplibre-gl.css';

interface MapViewProps {
  origin: Place | null;
  destination: Place | null;
  routes: RouteResult[];
  selectedRouteId: string | null;
  theme: Theme;
  onMapClick: (point: { lat: number; lon: number }) => void;
}

/**
 * Basemap: OpenFreeMap vector tiles, which need no API key and render sharp on a
 * phone at any zoom. Two styles are used so dark mode gets a genuinely dark map
 * rather than a dimmed light one. Set VITE_MAP_STYLE_LIGHT / VITE_MAP_STYLE_DARK to
 * point at another vector provider without touching this file.
 */
const STYLE_URLS: Record<Theme, string> = {
  light: (import.meta.env.VITE_MAP_STYLE_LIGHT as string | undefined) ?? 'https://tiles.openfreemap.org/styles/bright',
  dark: (import.meta.env.VITE_MAP_STYLE_DARK as string | undefined) ?? 'https://tiles.openfreemap.org/styles/dark',
};

const ROUTE_COLORS: Record<Theme, ExpressionSpecification> = {
  light: ['match', ['get', 'label'], 'safest', '#137a4b', 'balanced', '#b45309', 'fastest', '#1d4ed8', '#64748b'],
  dark: ['match', ['get', 'label'], 'safest', '#34d399', 'balanced', '#fbbf24', 'fastest', '#60a5fa', '#94a3b8'],
};

const CASING_COLORS: Record<Theme, string> = {
  light: 'rgba(255, 255, 255, 0.92)',
  dark: 'rgba(6, 14, 25, 0.9)',
};

const NASHIK_CENTER: [number, number] = [73.7898, 19.9975];

/**
 * Space the routes must avoid so they are never drawn behind the sheet.
 * Measured after layout because the sheet's height depends on its content.
 */
function fitPadding(): { top: number; bottom: number; left: number; right: number } {
  if (window.matchMedia('(min-width: 900px)').matches) {
    return { top: 64, bottom: 64, left: 64, right: 470 };
  }
  const sheetHeight = document.querySelector('.sheet')?.getBoundingClientRect().height;
  const bottom = Math.round(sheetHeight ?? window.innerHeight * 0.52);
  return { top: 80, bottom: bottom + 16, left: 36, right: 36 };
}

interface RouteProperties {
  label: string;
  selected: boolean;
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

/** A round pin with a white collar, legible on both basemap styles. */
function pinElement(kind: 'origin' | 'destination'): HTMLElement {
  const element = document.createElement('div');
  element.className = `pin pin-${kind}`;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

export function MapView({ origin, destination, routes, selectedRouteId, theme, onMapClick }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);
  const clickRef = useRef(onMapClick);
  const routesRef = useRef({ routes, selectedRouteId });
  const themeRef = useRef<Theme>(theme);
  const [ready, setReady] = useState(false);
  const [basemapFailed, setBasemapFailed] = useState(false);
  const lastFitRef = useRef('');
  const tilesSeenRef = useRef(false);

  clickRef.current = onMapClick;
  routesRef.current = { routes, selectedRouteId };
  themeRef.current = theme;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new MapLibreMap({
      container: containerRef.current,
      style: STYLE_URLS[theme],
      center: NASHIK_CENTER,
      zoom: 13,
      attributionControl: false,
    });
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

    // Source and layers live inside the style, so they are (re)created on every
    // style load — including the setStyle swap when the theme changes.
    const drawLayers = () => {
      if (!map.getSource('routes')) {
        map.addSource('routes', { type: 'geojson', data: routeFeatures(routesRef.current.routes, routesRef.current.selectedRouteId) });
      }
      if (!map.getLayer('routes-casing')) {
        map.addLayer({
          id: 'routes-casing',
          type: 'line',
          source: 'routes',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': CASING_COLORS[themeRef.current], 'line-width': 10, 'line-opacity': 0.95 },
        });
      }
      if (!map.getLayer('routes-line')) {
        map.addLayer({
          id: 'routes-line',
          type: 'line',
          source: 'routes',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': ROUTE_COLORS[themeRef.current],
            'line-width': ['case', ['==', ['get', 'selected'], true], 7.5, 4.5],
            'line-opacity': ['case', ['==', ['get', 'selected'], true], 1, 0.9],
          },
        });
      }
      setReady(true);
    };

    map.on('style.load', drawLayers);

    // A basemap that cannot load must say so: floating route lines over a blank
    // canvas look like a working map that happens to be empty.
    map.on('error', (event) => {
      if (tilesSeenRef.current) return;
      const message = String((event as { error?: { message?: string } }).error?.message ?? '');
      if (/style|tile|fetch|network|sprite|glyph/i.test(message)) setBasemapFailed(true);
    });
    map.once('idle', () => {
      tilesSeenRef.current = true;
      setBasemapFailed(false);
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
    // The map is created once; theme and route updates are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Theme swap: a different style document, same camera and same overlays.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    tilesSeenRef.current = false;
    map.setStyle(STYLE_URLS[theme], { diff: false });
  }, [theme]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const source = map.getSource('routes') as GeoJSONSource | undefined;
    source?.setData(routeFeatures(routes, selectedRouteId));
  }, [routes, selectedRouteId, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];

    if (origin) {
      markersRef.current.push(
        new Marker({ element: pinElement('origin'), anchor: 'center' }).setLngLat([origin.lon, origin.lat]).addTo(map),
      );
    }
    if (destination) {
      markersRef.current.push(
        new Marker({ element: pinElement('destination'), anchor: 'center' })
          .setLngLat([destination.lon, destination.lat])
          .addTo(map),
      );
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

  return (
    <>
      <div ref={containerRef} className="map" role="application" aria-label="Map of Nashik with route options" />
      {/* OSM's licence requires visible attribution, so it is written here as one
          compact line instead of MapLibre's multi-line control over the map. */}
      <p className="map-credit">
        ©{' '}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          OpenStreetMap
        </a>{' '}
        contributors ·{' '}
        <a href="https://openfreemap.org" target="_blank" rel="noreferrer">
          OpenFreeMap
        </a>
      </p>
      {basemapFailed && (
        <p className="map-fallback" role="status">
          The basemap could not load. Routes, scores and SOS still work.
        </p>
      )}
    </>
  );
}

import { useEffect, useRef, useState } from 'react';
import { ApiError, requestRoutes } from './api';
import { AuthError, getAuthToken, me, setAuthToken } from './authClient';
import { AuthPanel } from './components/AuthPanel';
import { MapView } from './components/MapView';
import { SosPanel } from './components/SosPanel';
import { PlaceInput } from './components/SearchBar';
import { RouteCards } from './components/RouteCards';
import { atForMode, TIME_MODE_LABELS, type TimeMode } from './lib/time';
import type { Place, RoutesResponse } from './types';

import './styles.css';

type Status = 'idle' | 'loading' | 'error';

export default function App() {
  const [origin, setOrigin] = useState<Place | null>(null);
  const [destination, setDestination] = useState<Place | null>(null);
  const [timeMode, setTimeMode] = useState<TimeMode>('now');
  const [response, setResponse] = useState<RoutesResponse | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [sos, setSos] = useState<{ open: boolean; intent: 'open' | 'send' }>({ open: false, intent: 'open' });
  const [authOpen, setAuthOpen] = useState(false);
  const [account, setAccount] = useState<{ signedIn: boolean; identifier: string | null }>({
    signedIn: false,
    identifier: null,
  });
  const resultsRef = useRef<HTMLDivElement | null>(null);

  // A stored session may have expired or been revoked; drop it quietly.
  useEffect(() => {
    if (!getAuthToken()) return;
    me()
      .then((result) => setAccount({ signedIn: result.signedIn, identifier: result.user.identifier }))
      .catch((caught: unknown) => {
        if (caught instanceof AuthError && caught.status === 401) {
          setAuthToken(null);
          setAccount({ signedIn: false, identifier: null });
        }
      });
  }, []);

  useEffect(() => {
    if (!origin || !destination) return;

    const controller = new AbortController();
    const at = atForMode(timeMode);
    setStatus('loading');
    setError(null);

    requestRoutes(
      { origin: { lat: origin.lat, lon: origin.lon }, destination: { lat: destination.lat, lon: destination.lon }, ...(at ? { at } : {}) },
      controller.signal,
    )
      .then((result) => {
        setResponse(result);
        setSelectedRouteId(result.routes[0]?.routeId ?? null);
        setStatus('idle');
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setStatus('error');
        setResponse(null);
        setError(
          caught instanceof ApiError
            ? caught.message
            : 'Could not reach the SafePath server. Check that the API is running and try again.',
        );
      });

    return () => controller.abort();
  }, [origin, destination, timeMode]);

  // On a phone the results are below the search form; bring them into view instead
  // of leaving someone staring at a "Routes" heading they have to discover.
  useEffect(() => {
    if (!response) return;
    const frame = window.requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      resultsRef.current?.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [response]);

  const useMyLocation = () => {
    if (!('geolocation' in navigator)) {
      setError('This browser cannot share your location.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setOrigin({
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          label: 'My location',
        });
      },
      () => setError('Location permission was denied. Type a starting point instead.'),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  const handleMapClick = (point: { lat: number; lon: number }) => {
    const place: Place = { lat: point.lat, lon: point.lon, label: 'Dropped pin' };
    if (!origin) setOrigin(place);
    else setDestination(place);
  };

  return (
    <div className="app">
      <MapView
        origin={origin}
        destination={destination}
        routes={response?.routes ?? []}
        selectedRouteId={selectedRouteId}
        onMapClick={handleMapClick}
      />

      <button
        type="button"
        className="sos-fab"
        aria-haspopup="dialog"
        onClick={() => setSos({ open: true, intent: 'send' })}
      >
        SOS
      </button>

      <div className={`sheet${response ? ' has-results' : ''}`}>
        <header className="app-head">
          <div>
            <h1>SafePath</h1>
            <p className="subtitle">Routes ranked by safety, not just speed · Nashik pilot</p>
          </div>
          <button type="button" className="account-button" onClick={() => setAuthOpen(true)}>
            {account.signedIn ? 'Account' : 'Sign in'}
          </button>
        </header>

        <div className="search">
          <PlaceInput
            label="From"
            placeholder="Search a starting point"
            value={origin}
            onSelect={setOrigin}
            onClear={() => setOrigin(null)}
          />
          <button type="button" className="link-button" onClick={useMyLocation}>
            Use my location
          </button>

          <PlaceInput
            label="To"
            placeholder="Search a destination"
            value={destination}
            onSelect={setDestination}
            onClear={() => setDestination(null)}
          />
          <p className="hint">Search, or tap the map to drop points.</p>
        </div>

        <div className="time-row" role="group" aria-label="Time of travel">
          {(Object.keys(TIME_MODE_LABELS) as TimeMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`chip${mode === timeMode ? ' chip-active' : ''}`}
              aria-pressed={mode === timeMode}
              onClick={() => setTimeMode(mode)}
            >
              {TIME_MODE_LABELS[mode]}
            </button>
          ))}
        </div>

        {status === 'loading' && (
          <p className="status" role="status">
            Scoring routes…
          </p>
        )}
        {status === 'error' && error && (
          <p className="status error" role="alert">
            {error}
          </p>
        )}
        {response && status === 'idle' && (
          <>
            <p className="status" role="status">
              {response.routes.length} routes ·{' '}
              {response.router === 'local-graph' ? 'local road graph' : 'OpenRouteService'}
            </p>
            <div ref={resultsRef} className="results">
              <RouteCards response={response} selectedRouteId={selectedRouteId} onSelect={setSelectedRouteId} />
            </div>
          </>
        )}
      </div>

      <SosPanel
        open={sos.open}
        intent={sos.intent}
        onClose={() => setSos({ open: false, intent: 'open' })}
      />

      <AuthPanel
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        signedIn={account.signedIn}
        identifier={account.identifier}
        onChange={setAccount}
      />
    </div>
  );
}

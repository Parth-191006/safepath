import { useEffect, useRef, useState } from 'react';
import { API_BASE, ApiError, requestRoutes } from './api';
import { AuthError, getAuthToken, me, setAuthToken } from './authClient';
import { AuthPanel } from './components/AuthPanel';
import { MapView } from './components/MapView';
import { Onboarding, onboardingSeen } from './components/Onboarding';
import { SosPanel } from './components/SosPanel';
import { PlaceInput } from './components/SearchBar';
import { RouteCards } from './components/RouteCards';
import { atForMode, TIME_MODE_LABELS, type TimeMode } from './lib/time';
import { applyTheme, initialTheme, type Theme } from './theme';
import type { Place, RoutesResponse } from './types';

import './styles.css';

type Status = 'idle' | 'loading' | 'error';

interface Account {
  signedIn: boolean;
  identifier: string | null;
  displayName: string | null;
}

/** Two real Nashik pairs, so a first visit can see routes without typing. */
const EXAMPLES: Array<{ label: string; from: Place; to: Place }> = [
  {
    label: 'College Road → Gangapur Road',
    from: { lat: 20.00432, lon: 73.76938, label: 'College Road, Nashik' },
    to: { lat: 20.00672, lon: 73.78345, label: 'Gangapur Road, Nashik' },
  },
  {
    label: 'Panchavati → College Road',
    from: { lat: 20.00668, lon: 73.79357, label: 'Panchavati, Nashik' },
    to: { lat: 20.00432, lon: 73.76938, label: 'College Road, Nashik' },
  },
];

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
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [walkthrough, setWalkthrough] = useState(() => !onboardingSeen());
  const [serverDown, setServerDown] = useState(false);
  const [account, setAccount] = useState<Account>({ signedIn: false, identifier: null, displayName: null });
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // A stored session may have expired or been revoked; drop it quietly.
  useEffect(() => {
    if (!getAuthToken()) return;
    me()
      .then((result) =>
        setAccount({
          signedIn: result.signedIn,
          identifier: result.user.identifier,
          displayName: result.user.displayName,
        }),
      )
      .catch((caught: unknown) => {
        if (caught instanceof AuthError && caught.status === 401) {
          setAuthToken(null);
          setAccount({ signedIn: false, identifier: null, displayName: null });
        }
      });
  }, []);

  // The whole app is client-side, so a stopped API looks like a broken app. Check it
  // and say so instead of letting every request fail one at a time.
  useEffect(() => {
    let cancelled = false;
    const ping = async () => {
      try {
        const reply = await fetch(`${API_BASE}/api/health`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(6000),
        });
        if (!cancelled) setServerDown(!reply.ok);
      } catch {
        if (!cancelled) setServerDown(true);
      }
    };
    void ping();
    const timer = window.setInterval(() => void ping(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!origin || !destination) return;

    const controller = new AbortController();
    const at = atForMode(timeMode);
    setStatus('loading');
    setError(null);

    requestRoutes(
      {
        origin: { lat: origin.lat, lon: origin.lon },
        destination: { lat: destination.lat, lon: destination.lon },
        ...(at ? { at } : {}),
      },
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

  const resetRoute = () => {
    setOrigin(null);
    setDestination(null);
    setResponse(null);
    setSelectedRouteId(null);
    setStatus('idle');
    setError(null);
  };

  const accountLabel = account.displayName?.trim() || account.identifier;
  const initial = (accountLabel ?? '').trim().slice(0, 1).toUpperCase();

  return (
    <div className="app">
      <MapView
        origin={origin}
        destination={destination}
        routes={response?.routes ?? []}
        selectedRouteId={selectedRouteId}
        theme={theme}
        onMapClick={handleMapClick}
      />

      <button
        type="button"
        className="sos-fab"
        aria-haspopup="dialog"
        onClick={() => setSos({ open: true, intent: 'send' })}
      >
        <span className="sos-fab-dot" aria-hidden="true" />
        SOS
      </button>

      <div ref={sheetRef} className={`sheet${response ? ' has-results' : ''}`}>
        <button
          type="button"
          className="sheet-grabber"
          aria-label="Back to search"
          onClick={() => sheetRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          <span aria-hidden="true" />
        </button>

        <header className="app-head">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M12 2.5 20 6v6c0 4.8-3.4 8.5-8 10-4.6-1.5-8-5.2-8-10V6z" strokeLinejoin="round" />
                <path d="m8.6 12.2 2.6 2.6 4.6-5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <div className="brand-text">
              <h1>SafePath</h1>
              <p className="subtitle">Safer routes · Nashik pilot</p>
            </div>
          </div>

          <div className="head-actions">
            <button
              type="button"
              className="icon-button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            >
              {theme === 'dark' ? (
                <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="4.2" />
                  <path d="M12 2v2.4M12 19.6V22M2 12h2.4M19.6 12H22M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7" strokeLinecap="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" strokeLinejoin="round" />
                </svg>
              )}
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => setWalkthrough(true)}
              aria-label="How SafePath works"
              title="How SafePath works"
            >
              ?
            </button>
            <button
              type="button"
              className={`account-button${account.signedIn ? ' signed-in' : ''}`}
              onClick={() => setAuthOpen(true)}
            >
              {account.signedIn ? (
                <>
                  <span className="account-avatar small" aria-hidden="true">
                    {initial || '·'}
                  </span>
                  Account
                </>
              ) : (
                'Sign in'
              )}
            </button>
          </div>
        </header>

        {serverDown && (
          <div className="server-banner" role="alert">
            <strong>SafePath server unreachable.</strong>
            <span>
              Routes, address search and sign-in need the API at <code>{API_BASE || window.location.origin}</code>.
              Start it on your computer, then reload.
            </span>
          </div>
        )}

        <div className="search">
          <div className="route-fields">
            <div className="field-rail" aria-hidden="true">
              <span className="rail-dot" />
              <span className="rail-dash" />
              <span className="rail-dot rail-dot-end" />
            </div>
            <div className="field-stack">
              <PlaceInput
                label="From"
                placeholder="Search a starting point"
                value={origin}
                onSelect={setOrigin}
                onClear={() => setOrigin(null)}
              />
              <PlaceInput
                label="To"
                placeholder="Search a destination"
                value={destination}
                onSelect={setDestination}
                onClear={() => setDestination(null)}
              />
            </div>
          </div>

          <div className="search-actions">
            <button type="button" className="ghost-button" onClick={useMyLocation}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="3.2" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" strokeLinecap="round" />
              </svg>
              Use my location
            </button>
            {(origin || destination) && (
              <button type="button" className="ghost-button" onClick={resetRoute}>
                Clear
              </button>
            )}
          </div>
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

        {!origin && !destination && status !== 'loading' && (
          <div className="empty-state">
            <p>
              <strong>Compare up to three ways to walk.</strong> Search above, tap the map twice, or start with an
              example.
            </p>
            <div className="example-row">
              {EXAMPLES.map((example) => (
                <button
                  key={example.label}
                  type="button"
                  className="example-chip"
                  onClick={() => {
                    setOrigin(example.from);
                    setDestination(example.to);
                  }}
                >
                  {example.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {status === 'loading' && (
          <div className="loading-cards" role="status">
            <span>Scoring routes…</span>
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        )}

        {status === 'error' && error && (
          <p className="status error" role="alert">
            {error}
          </p>
        )}

        {response && status === 'idle' && (
          <div ref={resultsRef} className="results">
            <RouteCards response={response} selectedRouteId={selectedRouteId} onSelect={setSelectedRouteId} />
          </div>
        )}
      </div>

      <SosPanel open={sos.open} intent={sos.intent} onClose={() => setSos({ open: false, intent: 'open' })} />

      <AuthPanel
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        signedIn={account.signedIn}
        identifier={account.identifier}
        displayName={account.displayName}
        onChange={setAccount}
      />

      <Onboarding open={walkthrough} onClose={() => setWalkthrough(false)} />
    </div>
  );
}

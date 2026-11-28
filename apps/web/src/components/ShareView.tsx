import { useEffect, useState } from 'react';
import { API_BASE } from '../api';
import './share.css';

interface SharePayload {
  status: 'active' | 'cancelled' | 'expired';
  active: boolean;
  startedAt: string;
  expiresAt: string;
  endedAt: string | null;
  lastFixAt: string | null;
  location: { lat: number; lon: number } | null;
}

type State = 'loading' | 'ready' | 'missing' | 'error';

function formatElapsed(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function ageSeconds(iso: string | null): number | null {
  if (!iso) return null;
  return Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
}

/**
 * Public page behind a share link: what a trusted contact sees.
 *
 * It only ever shows whether the SOS is still running and the last position while it
 * is active. When the SOS ends the server has already deleted the coordinates, so
 * this page cannot leak a location trail.
 */
export function ShareView({ token }: { token: string }) {
  const [state, setState] = useState<State>('loading');
  const [share, setShare] = useState<SharePayload | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const load = async () => {
      try {
        const response = await fetch(`${API_BASE}/api/share/${token}`, { cache: 'no-store' });
        if (response.status === 404) {
          if (!cancelled) setState('missing');
          return;
        }
        if (!response.ok) throw new Error(String(response.status));
        const payload = (await response.json()) as SharePayload;
        if (cancelled) return;
        setShare(payload);
        setState('ready');
        // Poll only while it is live; a finished SOS is not going to change again.
        if (payload.active) timer = window.setTimeout(load, 10_000);
      } catch {
        if (!cancelled) setState('error');
      }
    };

    void load();
    const ticker = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      window.clearInterval(ticker);
    };
  }, [token]);

  const fixAge = share ? ageSeconds(share.lastFixAt) : null;
  const mapUrl = share?.location
    ? `https://www.openstreetmap.org/?mlat=${share.location.lat}&mlon=${share.location.lon}#map=17/${share.location.lat}/${share.location.lon}`
    : null;

  return (
    <main className="share-page">
      <div className="share-card">
        <p className="share-brand">SafePath</p>

        {state === 'loading' && <h1>Loading…</h1>}

        {state === 'missing' && (
          <>
            <h1>This link is not valid</h1>
            <p>Ask the person who shared it to send a new SOS link.</p>
          </>
        )}

        {state === 'error' && (
          <>
            <h1>Could not load this SOS</h1>
            <p>Check your connection and reload. If someone may be in danger, call 112.</p>
          </>
        )}

        {state === 'ready' && share && (
          <>
            {share.active ? (
              <>
                <h1 className="share-active">SOS active</h1>
                <p className="share-timer">{formatElapsed(now - Date.parse(share.startedAt))}</p>
                <p className="share-line">
                  Started {new Date(share.startedAt).toLocaleTimeString()} · stops sharing at{' '}
                  {new Date(share.expiresAt).toLocaleTimeString()}
                </p>

                {share.location ? (
                  <>
                    <p className="share-coords">
                      Last location {share.location.lat.toFixed(5)}, {share.location.lon.toFixed(5)}
                      {fixAge !== null ? ` · updated ${fixAge}s ago` : ''}
                    </p>
                    <a className="share-map" href={mapUrl ?? '#'} target="_blank" rel="noreferrer">
                      Open in map
                    </a>
                  </>
                ) : (
                  <p className="share-line">No location has been shared yet. Try calling them.</p>
                )}

                <a className="share-call" href="tel:112">
                  Call 112
                </a>
              </>
            ) : (
              <>
                <h1 className="share-ended">
                  {share.status === 'cancelled' ? 'SOS ended' : 'SOS expired'}
                </h1>
                <p className="share-line">
                  {share.endedAt ? `Ended ${new Date(share.endedAt).toLocaleTimeString()}. ` : ''}
                  Location sharing has stopped and the stored coordinates were deleted.
                </p>
                <p className="share-line">Try calling them. If someone may be in danger, call 112.</p>
                <a className="share-call" href="tel:112">
                  Call 112
                </a>
              </>
            )}

            <p className="share-legal">
              SafePath is a pilot, not an emergency service. This page shows only what the person chose to share.
            </p>
          </>
        )}
      </div>
    </main>
  );
}

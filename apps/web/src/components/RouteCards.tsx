import type { CSSProperties } from 'react';
import { CONFIDENCE_TEXT, LABEL_COLORS, LABEL_TEXT, TIME_OF_DAY_TEXT } from '../api';
import { driversSummary, displayScore, formatDuration, formatExtra } from '../lib/format';
import type { RoutesResponse } from '../types';

interface RouteCardsProps {
  response: RoutesResponse;
  selectedRouteId: string | null;
  onSelect: (routeId: string) => void;
}

export function RouteCards({ response, selectedRouteId, onSelect }: RouteCardsProps) {
  return (
    <section className="routes" aria-label={`${response.routes.length} route options`}>
      <div className="routes-head">
        <div className="routes-title">
          <h2>
            Routes <span className="routes-count">{response.routes.length}</span>
          </h2>
          <span className="routes-source">
            {response.router === 'local-graph' ? 'local road graph' : 'OpenRouteService'}
          </span>
        </div>
        <span className={`time-badge time-${response.timeOfDay}`}>{TIME_OF_DAY_TEXT[response.timeOfDay]}</span>
      </div>

      {response.routes.map((route) => {
        const selected = route.routeId === selectedRouteId;
        const score = displayScore(route.effectiveScore);
        const color = LABEL_COLORS[route.label];
        return (
          <article
            key={route.routeId}
            className={`route-card${selected ? ' selected' : ''}`}
            style={{ '--route-color': color } as CSSProperties}
          >
            <button
              type="button"
              className="route-summary"
              aria-pressed={selected}
              onClick={() => onSelect(route.routeId)}
            >
              <span className="route-heading">
                <span className="swatch" style={{ backgroundColor: color }} aria-hidden="true" />
                <span className="route-label">{LABEL_TEXT[route.label]}</span>
                <span className="route-score">
                  {score}
                  <span className="score-suffix">/100</span>
                </span>
              </span>

              <span className="score-bar" aria-hidden="true">
                <i style={{ width: `${score}%` }} />
              </span>

              <span className="route-meta">
                <span className="meta-pill">{formatDuration(route.durationMinutes)}</span>
                <span className="meta-pill">{formatExtra(route.extraMinutes)}</span>
                <span className={`meta-pill conf-${route.confidenceLevel}`}>
                  {CONFIDENCE_TEXT[route.confidenceLevel]} confidence
                </span>
              </span>

              <span className="route-reason">{route.reason}</span>
            </button>

            <dl className="route-plain">
              <dt>Why</dt>
              <dd>{driversSummary(route.drivers)}</dd>
            </dl>

            {route.warnings.length > 0 && (
              <ul className="route-warnings">
                {route.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </article>
        );
      })}

      {response.notes.length > 0 && (
        <div className="route-notes">
          {response.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}

      <p className="disclaimer">{response.disclaimer}</p>
    </section>
  );
}

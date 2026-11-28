import { DEFAULT_SCORING_CONFIG, type ScoringConfig } from './config';
import { formatReason } from './format';
import { scoreRoute } from './route';
import type { RankedRoute, RouteCandidate, RouteLabel, RouteScore, TimeOfDay } from './types';

/** Deterministic comparator: safety first, then speed, then id (so tests never flake). */
function bySafety(a: RouteScore, b: RouteScore): number {
  return b.effectiveScore - a.effectiveScore || a.durationMinutes - b.durationMinutes || a.routeId.localeCompare(b.routeId);
}

/**
 * Score every candidate, penalise detours relative to the fastest one, and label
 * the three the user sees: Safest, Balanced, Fastest — returned safest first.
 *
 * Exactly three routes come back when three candidates are supplied; a fourth
 * candidate is scored but not shown, because more choices at night do not help.
 */
export function scoreAndRankRoutes(
  routes: RouteCandidate[],
  timeOfDay: TimeOfDay,
  config: ScoringConfig = DEFAULT_SCORING_CONFIG,
): RankedRoute[] {
  if (routes.length === 0) return [];

  const fastestDurationMinutes = routes.reduce(
    (fastest, route) => Math.min(fastest, route.durationMinutes),
    Number.POSITIVE_INFINITY,
  );

  const scored = routes.map((route) =>
    scoreRoute(route, { timeOfDay, config, fastestDurationMinutes }),
  );
  const bySafetyOrder = [...scored].sort(bySafety);
  const fastestRoute = [...scored].sort(
    (a, b) => a.durationMinutes - b.durationMinutes || bySafety(a, b),
  )[0];

  const selected = new Map<string, RouteLabel>();
  const safest = bySafetyOrder[0];
  if (safest) selected.set(safest.routeId, 'safest');

  // Only the genuinely quickest route may be called "fastest". When it is also the
  // safest, it keeps the safest label and the others become balanced/alternative —
  // labelling a slower route "fastest" would misstate travel time.
  if (!selected.has(fastestRoute.routeId)) selected.set(fastestRoute.routeId, 'fastest');

  const remaining = bySafetyOrder.filter((route) => !selected.has(route.routeId));
  const openSlots = 3 - selected.size;
  if (openSlots > 0 && remaining[0]) selected.set(remaining[0].routeId, 'balanced');
  if (openSlots > 1 && remaining[1]) selected.set(remaining[1].routeId, 'alternative');

  return bySafetyOrder
    .filter((route) => selected.has(route.routeId))
    .map((route) => {
      const label = selected.get(route.routeId) ?? 'balanced';
      const { reason, warnings } = formatReason(route);
      return { ...route, label, reason, warnings };
    });
}

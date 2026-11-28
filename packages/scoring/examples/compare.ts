/**
 * Step-1 demo: score the SAMPLE Nashik-shaped routes at day, evening and late
 * night and print what the UI will show.
 *
 *   npm run demo
 *
 * The fixtures are synthetic (see test/fixtures.ts) — this prints the shape of
 * the output, not a real safety claim about any street.
 */
import { resolveTimeOfDay, scoreAndRankRoutes, TIME_OF_DAY_LABELS, type TimeOfDay } from '../src/index';
import { balancedRoute, fastUnsafeRoute, safeRoute } from '../test/fixtures';

const CITY_TIME_ZONE = 'Asia/Kolkata';
const routes = [safeRoute, fastUnsafeRoute, balancedRoute];

const pad = (value: string, width: number): string => value.padEnd(width).slice(0, width);

function printScenario(label: string, instant: string, timeZone: string): void {
  const timeOfDay: TimeOfDay = resolveTimeOfDay(new Date(instant), timeZone);
  const ranked = scoreAndRankRoutes(routes, timeOfDay);

  console.log(`\n${label}  (${TIME_OF_DAY_LABELS[timeOfDay]}, ${instant} UTC)\n`);
  console.log(`${pad('LABEL', 10)}${pad('SCORE', 8)}${pad('CONF', 9)}${pad('EXTRA', 8)}ROUTE / REASON`);
  for (const route of ranked) {
    const extra = route.extraMinutes > 0 ? `+${route.extraMinutes}m` : '—';
    console.log(
      `${pad(route.label.toUpperCase(), 10)}${pad(route.score.toFixed(1), 8)}${pad(route.confidenceLevel, 9)}${pad(extra, 8)}${route.name ?? route.routeId}`,
    );
    console.log(`${pad('', 35)}${route.reason}`);
    for (const warning of route.warnings) console.log(`${pad('', 35)}! ${warning}`);
  }
}

console.log('SafePath — scoring engine demo (SAMPLE fixtures, not real street data)');
printScenario('DAYTIME TRIP · 11:30 local', '2026-01-01T06:00:00Z', CITY_TIME_ZONE);
printScenario('EVENING TRIP · 19:00 local', '2026-01-01T13:30:00Z', CITY_TIME_ZONE);
printScenario('LATE-NIGHT TRIP · 02:00 local', '2026-01-01T20:30:00Z', CITY_TIME_ZONE);

console.log(
  '\nScores are estimates from incomplete data — always shown with a confidence level, never as a guarantee.',
);

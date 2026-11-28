import type { RouteScore, SegmentScore } from './types';

/** Shown anywhere a score appears. Kept next to the formatter so copy and maths ship together. */
export const SAFETY_DISCLAIMER =
  'Safety scores are estimates built from public map data and user reports. They are not a guarantee of safety — trust your instincts, and call 112 in an emergency.';

/** "no lighting data for this stretch; dead-end lane" — used for the route's worst segment. */
export function describeSegment(segment: SegmentScore): string {
  const weakFactors = [...segment.factors]
    .sort((a, b) => a.score - b.score)
    .filter((factor) => factor.score < 60)
    .slice(0, 2);
  if (weakFactors.length === 0) return `scored ${segment.score}/100 overall`;
  return weakFactors.map((factor) => factor.note).join('; ');
}

/**
 * The one-liner a user reads instead of a number, e.g.
 * "+6 min, 82% of the road is lit, 3 open shops nearby".
 */
export function formatReason(route: RouteScore): { reason: string; warnings: string[] } {
  const parts: string[] = [];
  parts.push(route.extraMinutes >= 1 ? `+${Math.round(route.extraMinutes)} min` : 'fastest route');

  if (route.drivers.litFraction !== null) {
    parts.push(`${Math.round(route.drivers.litFraction * 100)}% of the road is lit`);
  }
  if (route.drivers.openPoiTotal !== null) {
    const shops = route.drivers.openPoiTotal;
    parts.push(`${shops} open shop${shops === 1 ? '' : 's'} nearby`);
  } else if (route.drivers.nearestSafeSpotMeters !== null && route.drivers.nearestSafeSpotMeters <= 400) {
    parts.push(`safe spot ${route.drivers.nearestSafeSpotMeters} m away`);
  }

  return { reason: parts.join(', '), warnings: buildWarnings(route) };
}

/** Specific, actionable caveats. Ordered by how much they matter for a decision. */
export function buildWarnings(route: RouteScore): string[] {
  const warnings: string[] = [];
  const worst = route.drivers.worstSegment;

  if (route.lowSegmentPenalty > 0 && worst) {
    warnings.push(`One ${worst.lengthMeters} m stretch scores only ${worst.score}/100 (${worst.reason}).`);
  }
  if (route.drivers.litDataCoverage < 0.5) {
    warnings.push(`Lighting is mapped for only ${Math.round(route.drivers.litDataCoverage * 100)}% of this route.`);
  }
  if (route.confidenceLevel !== 'high') {
    const label = route.confidenceLevel === 'medium' ? 'Medium' : 'Low';
    warnings.push(`${label} confidence: some data is missing here, so treat this score as a rough guide.`);
  }
  if (route.detourPenalty > 0) {
    warnings.push(
      `${Math.round((route.extraRatio - 1) * 100)}% longer than the fastest route, so it lost ${route.detourPenalty} points.`,
    );
  }

  return warnings;
}

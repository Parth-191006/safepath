import type { ConfidenceLevel, RouteDrivers } from '../types';

/** Score shown on a card: what ranking actually used (after the detour penalty). */
export function displayScore(effectiveScore: number): number {
  return Math.max(0, Math.min(100, Math.round(effectiveScore)));
}

export function formatDuration(minutes: number): string {
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function formatExtra(extraMinutes: number): string {
  if (extraMinutes < 1) return 'quickest';
  return `+${Math.round(extraMinutes)} min`;
}

export function confidenceLabel(level: ConfidenceLevel): string {
  if (level === 'high') return 'High confidence';
  if (level === 'medium') return 'Medium confidence';
  return 'Low confidence';
}

/**
 * One compact "what drove this" line. Missing data is stated as missing, never as
 * a zero: "shop data missing" is the honest phrasing when the POI gate is active.
 */
export function driversSummary(drivers: RouteDrivers): string {
  const parts: string[] = [];

  if (drivers.litFraction === null) parts.push('lighting data missing');
  else parts.push(`${Math.round(drivers.litFraction * 100)}% of surveyed road lit`);

  if (drivers.openPoiTotal === null) parts.push('shop data missing');
  else if (drivers.openPoiTotal === 0) parts.push('no mapped shops nearby');
  else parts.push(`${drivers.openPoiTotal} open places nearby`);

  if (drivers.nearestSafeSpotMeters !== null) parts.push(`nearest safe spot ${drivers.nearestSafeSpotMeters} m`);

  return parts.join(' · ');
}

/** Screen-reader friendly summary of the three options. */
export function routesAnnouncement(count: number): string {
  return count === 1 ? '1 route found' : `${count} routes found`;
}

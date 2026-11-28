export type TimeMode = 'now' | 'evening' | 'night';

/** The pilot city's zone. The server also resolves day/evening/night from the ISO time. */
export const CITY_TIME_ZONE = 'Asia/Kolkata';

export const TIME_MODE_LABELS: Record<TimeMode, string> = {
  now: 'Now',
  evening: 'Evening',
  night: 'Late night',
};

/**
 * Fixes a wall-clock hour in the city's time zone and returns the matching UTC
 * instant, so "Evening" means 19:30 in Nashik regardless of where the browser is.
 */
export function cityTimeToIso(hour: number, minute: number, timeZone: string, base: Date = new Date()): string {
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(base);

  const get = (type: string): number => Number.parseInt(dateParts.find((part) => part.type === type)?.value ?? '0', 10);
  const year = get('year');
  const month = get('month');
  const day = get('day');

  // First guess treats the wall-clock time as UTC, then corrects by the zone offset.
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const offset = zoneOffsetMs(new Date(guess), timeZone);
  return new Date(guess - offset).toISOString();
}

export function atForMode(mode: TimeMode, base: Date = new Date()): string | undefined {
  if (mode === 'now') return undefined;
  return cityTimeToIso(mode === 'evening' ? 19 : 23, 30, CITY_TIME_ZONE, base);
}

/** Milliseconds the zone is ahead of UTC at that instant. */
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);

  const get = (type: string): number => Number.parseInt(parts.find((part) => part.type === type)?.value ?? '0', 10);
  const hour = get('hour') % 24;
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second'));
  return asUtc - instant.getTime();
}

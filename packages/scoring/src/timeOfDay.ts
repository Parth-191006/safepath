import { DEFAULT_SCORING_CONFIG, type ScoringConfig } from './config';
import type { TimeOfDay } from './types';

export const TIME_OF_DAY_LABELS: Record<TimeOfDay, string> = {
  day: 'Day',
  evening: 'Evening',
  lateNight: 'Late night',
};

/** Classify an hour (0–23) into a scoring profile. Out-of-range hours wrap, so callers cannot crash us. */
export function timeOfDayForHour(hour: number, config: ScoringConfig = DEFAULT_SCORING_CONFIG): TimeOfDay {
  if (!Number.isFinite(hour)) throw new Error(`timeOfDayForHour expected a finite hour, got ${String(hour)}`);
  const normalized = ((Math.trunc(hour) % 24) + 24) % 24;
  const { dayStartHour, eveningStartHour, lateNightStartHour } = config.timeOfDay;

  if (normalized >= dayStartHour && normalized < eveningStartHour) return 'day';
  if (normalized >= eveningStartHour && normalized < lateNightStartHour) return 'evening';
  return 'lateNight';
}

/** The hour of the day *in the city*, not on the server. Asia/Kolkata is the pilot city's zone. */
export function localHour(date: Date, timeZone: string): number {
  if (Number.isNaN(date.getTime())) throw new Error('localHour received an invalid Date');
  const hourPart = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(date)
    .find((part) => part.type === 'hour');
  if (!hourPart) throw new Error(`Could not read the hour for time zone "${timeZone}"`);
  return Number.parseInt(hourPart.value, 10);
}

/** Single entry point used by the API: absolute time + city zone → scoring profile. */
export function resolveTimeOfDay(
  date: Date,
  timeZone: string,
  config: ScoringConfig = DEFAULT_SCORING_CONFIG,
): TimeOfDay {
  return timeOfDayForHour(localHour(date, timeZone), config);
}

import { describe, expect, it } from 'vitest';
import { localHour, resolveTimeOfDay, timeOfDayForHour, TIME_OF_DAY_LABELS } from '../src/index';

const KOLKATA = 'Asia/Kolkata';

describe('time-of-day resolution', () => {
  it('wraps out-of-range hours instead of throwing', () => {
    expect(timeOfDayForHour(-1)).toBe('lateNight'); // 23:00
    expect(timeOfDayForHour(30)).toBe('day'); // 06:00
    expect(timeOfDayForHour(24)).toBe('lateNight'); // 00:00
  });

  it('rejects non-finite hours', () => {
    expect(() => timeOfDayForHour(Number.NaN)).toThrow(/finite hour/);
  });

  it('reads the hour in the pilot city, not the server zone', () => {
    // 20:30 UTC is 02:00 the next day in Nashik.
    expect(localHour(new Date('2026-01-01T20:30:00Z'), KOLKATA)).toBe(2);
    // 06:00 UTC is 11:30 in India.
    expect(localHour(new Date('2026-01-01T06:00:00Z'), KOLKATA)).toBe(11);
  });

  it('maps a UTC instant to late night for a night-time trip in India', () => {
    expect(resolveTimeOfDay(new Date('2026-01-01T20:30:00Z'), KOLKATA)).toBe('lateNight');
  });

  it('maps a daytime UTC instant to day for India', () => {
    expect(resolveTimeOfDay(new Date('2026-01-01T06:00:00Z'), KOLKATA)).toBe('day');
  });

  it('maps an evening trip correctly', () => {
    // 13:30 UTC = 19:00 IST.
    expect(resolveTimeOfDay(new Date('2026-01-01T13:30:00Z'), KOLKATA)).toBe('evening');
  });

  it('throws on an invalid Date', () => {
    expect(() => localHour(new Date('not a date'), KOLKATA)).toThrow(/invalid Date/);
  });

  it('exposes display labels', () => {
    expect(TIME_OF_DAY_LABELS.lateNight).toBe('Late night');
  });
});

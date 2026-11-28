import { describe, expect, it } from 'vitest';
import { atForMode, cityTimeToIso } from '../src/lib/time';

describe('cityTimeToIso', () => {
  it('converts a Nashik wall-clock time to the right UTC instant', () => {
    const base = new Date('2026-11-13T10:00:00Z');
    // 19:30 IST is 14:00 UTC the same day.
    expect(cityTimeToIso(19, 30, 'Asia/Kolkata', base)).toBe('2026-11-13T14:00:00.000Z');
  });

  it('handles a late-night time that lands the same UTC day', () => {
    const base = new Date('2026-11-13T10:00:00Z');
    // 23:30 IST is 18:00 UTC.
    expect(cityTimeToIso(23, 30, 'Asia/Kolkata', base)).toBe('2026-11-13T18:00:00.000Z');
  });

  it('is independent of the browser zone by taking the zone explicitly', () => {
    expect(cityTimeToIso(19, 30, 'UTC', new Date('2026-11-13T10:00:00Z'))).toBe('2026-11-13T19:30:00.000Z');
  });
});

describe('atForMode', () => {
  it('omits the timestamp for “now” so the server clock is used', () => {
    expect(atForMode('now')).toBeUndefined();
  });

  it('pins evening and late night to city-local times', () => {
    const base = new Date('2026-11-13T10:00:00Z');
    expect(atForMode('evening', base)).toBe('2026-11-13T14:00:00.000Z');
    expect(atForMode('night', base)).toBe('2026-11-13T18:00:00.000Z');
  });
});

import { describe, expect, it } from 'vitest';
import { confidenceLabel, displayScore, driversSummary, formatDuration, formatExtra } from '../src/lib/format';
import type { RouteDrivers } from '../src/types';

const drivers: RouteDrivers = {
  litFraction: 0.82,
  litDataCoverage: 1,
  openPoiTotal: 3,
  nearestSafeSpotMeters: 140,
  incidentCount: 0,
  worstSegment: { segmentId: 's1', lengthMeters: 75, score: 40, reason: 'unlit' },
};

describe('displayScore', () => {
  it('rounds and clamps the ranking score', () => {
    expect(displayScore(64.4)).toBe(64);
    expect(displayScore(-3)).toBe(0);
    expect(displayScore(140)).toBe(100);
  });
});

describe('formatDuration', () => {
  it('formats minutes and hours', () => {
    expect(formatDuration(8.4)).toBe('8 min');
    expect(formatDuration(59.4)).toBe('59 min');
    expect(formatDuration(59.6)).toBe('1 h');
    expect(formatDuration(75)).toBe('1 h 15 min');
    expect(formatDuration(120)).toBe('2 h');
  });
});

describe('formatExtra', () => {
  it('never shows a fake detour for the quickest route', () => {
    expect(formatExtra(0)).toBe('quickest');
    expect(formatExtra(0.4)).toBe('quickest');
    expect(formatExtra(6.2)).toBe('+6 min');
  });
});

describe('confidenceLabel', () => {
  it('uses plain words', () => {
    expect(confidenceLabel('high')).toBe('High confidence');
    expect(confidenceLabel('low')).toBe('Low confidence');
  });
});

describe('driversSummary', () => {
  it('states missing data as missing instead of zero', () => {
    expect(driversSummary(drivers)).toBe(
      '82% of surveyed road lit · 3 open places nearby · nearest safe spot 140 m',
    );

    const missing = driversSummary({
      ...drivers,
      litFraction: null,
      openPoiTotal: null,
      nearestSafeSpotMeters: null,
    });
    expect(missing).toBe('lighting data missing · shop data missing');
    expect(missing).not.toContain('0%');
  });

  it('distinguishes an empty street from unknown shop data', () => {
    expect(driversSummary({ ...drivers, openPoiTotal: 0 })).toContain('no mapped shops nearby');
  });
});

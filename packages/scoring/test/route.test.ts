import { describe, expect, it } from 'vitest';
import { DEFAULT_SCORING_CONFIG, scoreRoute, type RouteCandidate } from '../src/index';
import { darkAlley, litMainRoad, safeRoute, segment, unsurveyedLane } from './fixtures';

describe('scoreRoute', () => {
  it('throws instead of inventing a score for an empty route', () => {
    expect(() => scoreRoute({ id: 'empty', durationMinutes: 5, segments: [] }, { timeOfDay: 'day' })).toThrow(
      /no segments/,
    );
  });

  it('length-weights segment scores', () => {
    const mostlySafe: RouteCandidate = {
      id: 'mostly-safe',
      durationMinutes: 10,
      segments: [
        segment({ ...litMainRoad, id: 'long-safe', lengthMeters: 900 }),
        segment({ ...darkAlley, id: 'short-bad', lengthMeters: 100 }),
      ],
    };
    const mostlyBad: RouteCandidate = {
      id: 'mostly-bad',
      durationMinutes: 10,
      segments: [
        segment({ ...litMainRoad, id: 'short-safe', lengthMeters: 100 }),
        segment({ ...darkAlley, id: 'long-bad', lengthMeters: 900 }),
      ],
    };

    expect(scoreRoute(mostlySafe, { timeOfDay: 'lateNight' }).score).toBeGreaterThan(
      scoreRoute(mostlyBad, { timeOfDay: 'lateNight' }).score,
    );
  });

  it('penalises a single very low stretch below the critical threshold', () => {
    const route: RouteCandidate = {
      id: 'one-bad-stretch',
      durationMinutes: 14,
      segments: [
        segment({ ...litMainRoad, id: 'good-1', lengthMeters: 400 }),
        segment({ ...darkAlley, id: 'bad', lengthMeters: 80 }),
        segment({ ...litMainRoad, id: 'good-2', lengthMeters: 400 }),
      ],
    };
    const scored = scoreRoute(route, { timeOfDay: 'lateNight' });
    expect(scored.drivers.worstSegment.segmentId).toBe('bad');
    expect(scored.lowSegmentPenalty).toBeGreaterThan(0);
    expect(scored.score).toBeLessThan(scored.rawScore);
    expect(scored.drivers.worstSegment.reason.length).toBeGreaterThan(0);
  });

  it('applies no penalty when every stretch is acceptable', () => {
    const scored = scoreRoute(safeRoute, { timeOfDay: 'day' });
    expect(scored.lowSegmentPenalty).toBe(0);
    expect(scored.score).toBe(scored.rawScore);
  });

  it('caps the worst-stretch penalty at the configured maximum', () => {
    const route: RouteCandidate = {
      id: 'all-bad',
      durationMinutes: 9,
      segments: [segment({ ...darkAlley, id: 'bad-1' }), segment({ ...darkAlley, id: 'bad-2' })],
    };
    const scored = scoreRoute(route, { timeOfDay: 'lateNight' });
    expect(scored.lowSegmentPenalty).toBeLessThanOrEqual(DEFAULT_SCORING_CONFIG.lowSegment.maxPenalty);
  });

  it('reports high confidence only when the data supports it', () => {
    const rich = scoreRoute(safeRoute, { timeOfDay: 'day' });
    const poor: RouteCandidate = {
      id: 'unsurveyed',
      durationMinutes: 11,
      segments: [segment({ ...unsurveyedLane, id: 'u1' }), segment({ ...unsurveyedLane, id: 'u2' })],
    };
    expect(rich.confidenceLevel).toBe('high');
    expect(scoreRoute(poor, { timeOfDay: 'day' }).confidenceLevel).toBe('low');
  });

  it('computes extra time and detour penalty against the fastest route', () => {
    const sameRoute: RouteCandidate = { ...safeRoute, durationMinutes: 28 };
    const scored = scoreRoute(sameRoute, { timeOfDay: 'day', fastestDurationMinutes: 14 });
    expect(scored.extraMinutes).toBe(14);
    expect(scored.extraRatio).toBe(2);
    expect(scored.detourPenalty).toBe(DEFAULT_SCORING_CONFIG.detour.maxPenalty);
    expect(scored.effectiveScore).toBeLessThan(scored.score);
  });

  it('does not penalise a route that is within the allowed detour', () => {
    const slightlyLonger: RouteCandidate = { ...safeRoute, durationMinutes: 15 };
    const scored = scoreRoute(slightlyLonger, { timeOfDay: 'day', fastestDurationMinutes: 14 });
    expect(scored.detourPenalty).toBe(0);
    expect(scored.effectiveScore).toBe(scored.score);
  });

  it('aggregates drivers used to explain the route', () => {
    const route: RouteCandidate = {
      id: 'mixed',
      durationMinutes: 12,
      segments: [
        segment({ id: 'lit', lengthMeters: 100, lit: 'yes', openPoiCount: 2, nearestSafeSpotMeters: 500 }),
        segment({ id: 'unlit', lengthMeters: 100, lit: 'no', openPoiCount: 3, nearestSafeSpotMeters: 250 }),
        segment({ id: 'unknown-lit', lengthMeters: 200, lit: null, openPoiCount: null, nearestSafeSpotMeters: null }),
      ],
    };
    const scored = scoreRoute(route, { timeOfDay: 'evening' });
    expect(scored.lengthMeters).toBe(400);
    expect(scored.drivers.litFraction).toBe(0.5);
    expect(scored.drivers.litDataCoverage).toBe(0.5);
    expect(scored.drivers.openPoiTotal).toBe(5);
    expect(scored.drivers.nearestSafeSpotMeters).toBe(250);
  });

  it('is deterministic for identical input', () => {
    const options = { timeOfDay: 'lateNight' as const, fastestDurationMinutes: 12 };
    expect(JSON.stringify(scoreRoute(safeRoute, options))).toBe(JSON.stringify(scoreRoute(safeRoute, options)));
  });
});

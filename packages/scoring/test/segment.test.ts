import { describe, expect, it } from 'vitest';
import { scoreSegment, type SegmentFeatures } from '../src/index';
import { darkAlley, litMainRoad, segment, unsurveyedLane } from './fixtures';

const unlitCopy = (features: SegmentFeatures): SegmentFeatures => ({
  ...features,
  lit: 'no',
  lampDensityPer100m: 0,
});

describe('scoreSegment', () => {
  it('returns one entry per factor', () => {
    const scored = scoreSegment(litMainRoad, 'day');
    expect(scored.factors).toHaveLength(6);
    expect(scored.segmentId).toBe(litMainRoad.id);
    expect(scored.lengthMeters).toBe(litMainRoad.lengthMeters);
  });

  it('scores a lit busy road above a dark dead end', () => {
    expect(scoreSegment(litMainRoad, 'day').score).toBeGreaterThan(scoreSegment(darkAlley, 'day').score);
  });

  it('makes lighting matter far more at night than during the day', () => {
    const litDay = scoreSegment(litMainRoad, 'day').score;
    const unlitDay = scoreSegment(unlitCopy(litMainRoad), 'day').score;
    const litNight = scoreSegment(litMainRoad, 'lateNight').score;
    const unlitNight = scoreSegment(unlitCopy(litMainRoad), 'lateNight').score;

    expect(unlitNight).toBeLessThan(litNight);
    expect(litNight - unlitNight).toBeGreaterThan(litDay - unlitDay);
  });

  it('stays near neutral and low-confidence when nothing is surveyed', () => {
    for (const timeOfDay of ['day', 'evening', 'lateNight'] as const) {
      const scored = scoreSegment(unsurveyedLane, timeOfDay);
      expect(scored.score).toBeGreaterThan(40);
      expect(scored.score).toBeLessThan(60);
      expect(scored.confidence).toBeLessThan(0.5);
    }
  });

  it('keeps scores and confidence in range for extreme inputs', () => {
    const worstCase = segment({
      id: 'worst',
      roadClass: 'path',
      lit: 'no',
      lampDensityPer100m: 0,
      poiDensityPer100m: 0,
      openPoiCount: 0,
      transitStopsNearby: 0,
      incidents: [{ severity: 1, daysAgo: 0, source: 'official' }],
      darknessReports: 10,
      distanceToMainRoadMeters: 500,
      isDeadEnd: true,
      nearParkOrConstruction: true,
      nearestSafeSpotMeters: 5000,
    });
    const scored = scoreSegment(worstCase, 'lateNight');
    expect(scored.score).toBeGreaterThanOrEqual(0);
    expect(scored.confidence).toBeLessThanOrEqual(1);
    expect(scored.factors.every((factor) => factor.score <= 100)).toBe(true);
  });

  it('is deterministic for identical input', () => {
    expect(JSON.stringify(scoreSegment(litMainRoad, 'evening'))).toBe(
      JSON.stringify(scoreSegment(litMainRoad, 'evening')),
    );
  });
});

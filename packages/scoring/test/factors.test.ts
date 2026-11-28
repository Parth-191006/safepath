import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCORING_CONFIG,
  scoreActivity,
  scoreFootfall,
  scoreIncidents,
  scoreIsolation,
  scoreLighting,
  scoreSafeSpots,
} from '../src/index';
import { darkAlley, litMainRoad, segment, unsurveyedLane } from './fixtures';

const cfg = DEFAULT_SCORING_CONFIG;

describe('lighting factor', () => {
  it('scores a tagged lit road high and an unlit road low', () => {
    expect(scoreLighting(litMainRoad, cfg).score).toBeGreaterThan(80);
    expect(scoreLighting(darkAlley, cfg).score).toBeLessThan(20);
  });

  it('falls back to muted lamp-based evidence when the lit tag is missing', () => {
    const lampsOnly = scoreLighting(segment({ id: 'lamps', lit: null, lampDensityPer100m: 0.4 }), cfg);
    expect(lampsOnly.score).toBeGreaterThan(50);
    expect(lampsOnly.score).toBeLessThan(90);
    expect(lampsOnly.confidence).toBeCloseTo(cfg.lighting.lampConfidence, 5);
    expect(lampsOnly.note).toContain('street lamps');
  });

  it('uses the neutral default with low confidence when there is no lighting data', () => {
    const factor = scoreLighting(unsurveyedLane, cfg);
    expect(factor.score).toBe(cfg.neutralScore);
    expect(factor.confidence).toBe(cfg.neutralConfidence);
  });

  it('subtracts verified broken-light reports, capped', () => {
    const base = scoreLighting(segment({ id: 'reports-0', darknessReports: 0 }), cfg).score;
    const two = scoreLighting(segment({ id: 'reports-2', darknessReports: 2 }), cfg).score;
    const many = scoreLighting(segment({ id: 'reports-9', darknessReports: 9 }), cfg).score;
    expect(base - two).toBeCloseTo(24, 5); // 2 * 12
    expect(base - many).toBeCloseTo(cfg.lighting.maxDarknessPenalty, 5);
  });
});

describe('activity factor', () => {
  it('is neutral when POI data is missing', () => {
    const factor = scoreActivity(unsurveyedLane, cfg);
    expect(factor.score).toBe(cfg.neutralScore);
    expect(factor.confidence).toBeLessThan(0.3);
  });

  it('rises with open-place density and saturates at the configured maximum', () => {
    const empty = scoreActivity(segment({ id: 'empty', poiDensityPer100m: 0 }), cfg);
    const busy = scoreActivity(segment({ id: 'busy', poiDensityPer100m: 3 }), cfg);
    const saturated = scoreActivity(segment({ id: 'saturated', poiDensityPer100m: 40 }), cfg);
    expect(empty.score).toBeCloseTo(cfg.activity.minScore, 5);
    expect(busy.score).toBeGreaterThan(empty.score);
    expect(saturated.score).toBeCloseTo(cfg.activity.maxScore, 5);
  });
});

describe('footfall factor', () => {
  it('ranks a main road above a path', () => {
    const main = scoreFootfall(segment({ id: 'main', roadClass: 'primary' }), cfg);
    const path = scoreFootfall(segment({ id: 'path', roadClass: 'path' }), cfg);
    expect(main.score).toBeGreaterThan(path.score);
  });

  it('adds a bounded bonus for transit stops', () => {
    const withoutStops = scoreFootfall(segment({ id: 'no-stops', transitStopsNearby: 0 }), cfg).score;
    const withStops = scoreFootfall(segment({ id: 'stops', transitStopsNearby: 3 }), cfg).score;
    const manyStops = scoreFootfall(segment({ id: 'many-stops', transitStopsNearby: 50 }), cfg).score;
    expect(withStops).toBeGreaterThan(withoutStops);
    expect(manyStops - withoutStops).toBeCloseTo(cfg.footfall.maxTransitBonus, 5);
  });

  it('is uncertain but not neutral when only road class is known', () => {
    const factor = scoreFootfall(segment({ id: 'class-only', transitStopsNearby: null, poiDensityPer100m: null }), cfg);
    expect(factor.confidence).toBeCloseTo(0.55, 5);
    expect(factor.note).toContain('road');
  });
});

describe('incidents factor', () => {
  it('is neutral when there is no incident data at all', () => {
    const factor = scoreIncidents(unsurveyedLane, cfg);
    expect(factor.score).toBe(cfg.neutralScore);
    expect(factor.note).toContain('no incident data');
  });

  it('rewards an empty incident list differently from missing data', () => {
    const none = scoreIncidents(segment({ id: 'none', incidents: [] }), cfg);
    expect(none.score).toBe(100);
    expect(none.confidence).toBe(cfg.incidents.noneRecordedConfidence);
  });

  it('punishes a fresh serious incident but never below the saturation floor', () => {
    const fresh = scoreIncidents(
      segment({ id: 'fresh', incidents: [{ severity: 1, daysAgo: 0, source: 'official' }] }),
      cfg,
    );
    expect(fresh.score).toBeCloseTo(100 * (1 - cfg.incidents.maxImpact), 5);
    expect(fresh.confidence).toBe(cfg.incidents.sourceConfidence.official);
  });

  it('decays old incidents toward harmless', () => {
    const recent = scoreIncidents(
      segment({ id: 'recent', incidents: [{ severity: 1, daysAgo: 30, source: 'official' }] }),
      cfg,
    ).score;
    const old = scoreIncidents(
      segment({ id: 'old', incidents: [{ severity: 1, daysAgo: 10 * 365, source: 'official' }] }),
      cfg,
    ).score;
    expect(old).toBeGreaterThan(recent);
    expect(old).toBeGreaterThan(99.9);
  });

  it('counts sample incidents as weak evidence', () => {
    const sample = scoreIncidents(darkAlley, cfg);
    expect(sample.confidence).toBe(cfg.incidents.sourceConfidence.sample);
  });
});

describe('isolation factor', () => {
  it('scores a road beside through traffic as not isolated', () => {
    expect(scoreIsolation(litMainRoad, cfg).score).toBe(100);
  });

  it('penalises distance from main roads, dead ends, parks and paths', () => {
    const near = scoreIsolation(segment({ id: 'near', distanceToMainRoadMeters: 0 }), cfg).score;
    const far = scoreIsolation(segment({ id: 'far', distanceToMainRoadMeters: 300 }), cfg).score;
    const deadEnd = scoreIsolation(segment({ id: 'dead', isDeadEnd: true }), cfg).score;
    const park = scoreIsolation(segment({ id: 'park', nearParkOrConstruction: true }), cfg).score;
    const path = scoreIsolation(segment({ id: 'path', roadClass: 'path', distanceToMainRoadMeters: 300 }), cfg).score;
    expect(far).toBeLessThan(near);
    expect(deadEnd).toBeLessThan(near);
    expect(park).toBeLessThan(near);
    expect(path).toBeLessThan(far);
  });

  it('pulls toward neutral (not toward safe) when the main-road distance is unknown', () => {
    const factor = scoreIsolation(unsurveyedLane, cfg);
    expect(factor.score).toBeGreaterThan(cfg.neutralScore);
    expect(factor.score).toBeLessThan(90);
    expect(factor.confidence).toBeLessThan(0.5);
  });
});

describe('safe-spot factor', () => {
  it('decreases with distance and saturates at both ends', () => {
    const close = scoreSafeSpots(segment({ id: 'close', nearestSafeSpotMeters: 50 }), cfg).score;
    const mid = scoreSafeSpots(segment({ id: 'mid', nearestSafeSpotMeters: 600 }), cfg).score;
    const remote = scoreSafeSpots(segment({ id: 'remote', nearestSafeSpotMeters: 5000 }), cfg).score;
    expect(close).toBe(cfg.safeSpots.maxScore);
    expect(remote).toBe(cfg.safeSpots.minScore);
    expect(mid).toBeLessThan(close);
    expect(mid).toBeGreaterThan(remote);
  });

  it('is neutral without safe-spot data', () => {
    expect(scoreSafeSpots(unsurveyedLane, cfg).score).toBe(cfg.neutralScore);
  });
});

describe('all factors', () => {
  it('always return bounded scores and confidence', () => {
    for (const features of [litMainRoad, darkAlley, unsurveyedLane]) {
      const factors = [
        scoreLighting(features, cfg),
        scoreActivity(features, cfg),
        scoreFootfall(features, cfg),
        scoreIncidents(features, cfg),
        scoreIsolation(features, cfg),
        scoreSafeSpots(features, cfg),
      ];
      for (const factor of factors) {
        expect(factor.score).toBeGreaterThanOrEqual(0);
        expect(factor.score).toBeLessThanOrEqual(100);
        expect(factor.confidence).toBeGreaterThanOrEqual(0);
        expect(factor.confidence).toBeLessThanOrEqual(1);
        expect(factor.note.length).toBeGreaterThan(0);
      }
    }
  });
});

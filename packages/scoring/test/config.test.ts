import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCORING_CONFIG,
  FACTOR_KEYS,
  TIME_OF_DAY_KEYS,
  timeOfDayForHour,
  validateConfig,
  type ScoringConfig,
} from '../src/index';

describe('scoring config', () => {
  it('has factor weights that sum to 1 for every time-of-day profile', () => {
    for (const timeOfDay of TIME_OF_DAY_KEYS) {
      const weights = DEFAULT_SCORING_CONFIG.weights[timeOfDay];
      const sum = FACTOR_KEYS.reduce((total, factor) => total + weights[factor], 0);
      expect(sum).toBeCloseTo(1, 5);
    }
  });

  it('passes its own validation', () => {
    expect(validateConfig(DEFAULT_SCORING_CONFIG)).toEqual([]);
  });

  it('gives lighting and isolation far more weight at night than by day', () => {
    const day = DEFAULT_SCORING_CONFIG.weights.day;
    const night = DEFAULT_SCORING_CONFIG.weights.lateNight;
    expect(night.lighting).toBeGreaterThan(day.lighting * 2);
    expect(night.isolation).toBeGreaterThan(day.isolation);
    expect(day.activity + day.footfall).toBeGreaterThan(night.activity + night.footfall);
  });

  it('rejects weights that do not sum to 1', () => {
    const broken: ScoringConfig = {
      ...DEFAULT_SCORING_CONFIG,
      weights: {
        ...DEFAULT_SCORING_CONFIG.weights,
        day: { ...DEFAULT_SCORING_CONFIG.weights.day, lighting: 0.5 },
      },
    };
    const errors = validateConfig(broken);
    expect(errors.some((error) => error.includes('weights.day must sum to 1'))).toBe(true);
  });

  it('rejects an inverted confidence ladder', () => {
    const broken: ScoringConfig = {
      ...DEFAULT_SCORING_CONFIG,
      confidence: { high: 0.3, medium: 0.6 },
    };
    expect(validateConfig(broken)).toContain('confidence.high must be greater than confidence.medium');
  });

  it('is frozen so a stray mutation cannot change scoring silently', () => {
    expect(Object.isFrozen(DEFAULT_SCORING_CONFIG.weights.lateNight)).toBe(true);
    expect(() => {
      (DEFAULT_SCORING_CONFIG as { neutralScore: number }).neutralScore = 0;
    }).toThrow();
  });

  it('classifies the configured hour boundaries', () => {
    expect(timeOfDayForHour(5)).toBe('lateNight');
    expect(timeOfDayForHour(6)).toBe('day');
    expect(timeOfDayForHour(17)).toBe('day');
    expect(timeOfDayForHour(18)).toBe('evening');
    expect(timeOfDayForHour(21)).toBe('evening');
    expect(timeOfDayForHour(22)).toBe('lateNight');
  });
});

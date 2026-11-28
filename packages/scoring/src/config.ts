/**
 * THE tuning file. Every number that shapes a safety score lives here.
 *
 * Weights must sum to 1 per time-of-day profile — `validateConfig` enforces it
 * and the default config is validated at import time, so a bad edit fails fast
 * instead of silently producing wrong scores.
 */
import {
  FACTOR_KEYS,
  TIME_OF_DAY_KEYS,
  type FactorWeights,
  type RoadClass,
  type TimeOfDay,
} from './types';

export interface ScoringConfig {
  /** Version stamp so stored scores can be traced back to the weights that produced them. */
  version: string;
  /** Score given to a factor when its input is missing. Neutral on purpose: missing data must not punish a road. */
  neutralScore: number;
  /** Confidence given to a missing factor. This is where missing data "costs" us. */
  neutralConfidence: number;
  weights: Record<TimeOfDay, FactorWeights>;
  timeOfDay: {
    /** [dayStartHour, eveningStartHour) is day; [eveningStartHour, lateNightStartHour) is evening; the rest is late night. */
    dayStartHour: number;
    eveningStartHour: number;
    lateNightStartHour: number;
  };
  lighting: {
    litYesScore: number;
    litNoScore: number;
    /** Lamp density (per 100 m) that maps to a fully lit score. */
    fullLampDensityPer100m: number;
    lampMinScore: number;
    lampMaxScore: number;
    /** Confidence when lamps are the only lighting evidence (unmapped lamps look like darkness). */
    lampConfidence: number;
    darknessReportPenalty: number;
    maxDarknessPenalty: number;
  };
  activity: {
    /** Open places per 100 m that count as a busy stretch. */
    fullDensityPer100m: number;
    minScore: number;
    maxScore: number;
  };
  footfall: {
    roadClassScore: Record<RoadClass, number>;
    transitBonusPerStop: number;
    maxTransitBonus: number;
    poiBonusMax: number;
    poiBonusFullDensity: number;
  };
  incidents: {
    /** Days for an incident's weight to halve. */
    halfLifeDays: number;
    /** Ceiling on total incident impact so one bad record cannot force a 0. */
    maxImpact: number;
    sourceConfidence: Record<'sample' | 'official' | 'crowd', number>;
    /** Incident data exists but nothing was recorded nearby. */
    noneRecordedConfidence: number;
  };
  isolation: {
    /** Within this distance of a main road, isolation is not penalised at all. */
    mainRoadFreeMeters: number;
    /** At/after this distance, the full main-road penalty applies. */
    mainRoadFarMeters: number;
    maxMainRoadPenalty: number;
    deadEndPenalty: number;
    parkPenalty: number;
    roadClassPenalty: Partial<Record<RoadClass, number>>;
  };
  safeSpots: {
    nearMeters: number;
    farMeters: number;
    maxScore: number;
    minScore: number;
  };
  confidence: {
    /** >= high → High confidence. */
    high: number;
    /** >= medium → Medium confidence, otherwise Low. */
    medium: number;
  };
  lowSegment: {
    /** A segment below this score triggers the single-worst-segment penalty. */
    criticalScore: number;
    /** Maximum points removed from a route for one very bad stretch. */
    maxPenalty: number;
  };
  detour: {
    /** Routes longer than this multiple of the fastest route are penalised. */
    maxRatio: number;
    /** Points removed per 1.0 of excess ratio (e.g. 1.6 → (1.6-1.4)*60 = 12 points). */
    penaltyPerExcessRatio: number;
    maxPenalty: number;
  };
}

export const DEFAULT_SCORING_CONFIG: ScoringConfig = deepFreeze({
  version: '2026-11-13.1',
  neutralScore: 50,
  neutralConfidence: 0.25,

  /**
   * Weights by time of day. Read left to right: as it gets later, lighting and
   * isolation take over from shops, crowds and safe spots.
   */
  weights: {
    day: { lighting: 0.1, activity: 0.2, footfall: 0.25, incidents: 0.2, isolation: 0.1, safeSpots: 0.15 },
    evening: { lighting: 0.22, activity: 0.18, footfall: 0.2, incidents: 0.2, isolation: 0.15, safeSpots: 0.05 },
    lateNight: { lighting: 0.32, activity: 0.08, footfall: 0.12, incidents: 0.22, isolation: 0.2, safeSpots: 0.06 },
  },

  timeOfDay: { dayStartHour: 6, eveningStartHour: 18, lateNightStartHour: 22 },

  lighting: {
    litYesScore: 92,
    litNoScore: 12,
    fullLampDensityPer100m: 0.8,
    lampMinScore: 15,
    lampMaxScore: 90,
    lampConfidence: 0.5,
    darknessReportPenalty: 12,
    maxDarknessPenalty: 36,
  },

  activity: {
    fullDensityPer100m: 2.5,
    minScore: 15,
    maxScore: 92,
  },

  footfall: {
    roadClassScore: {
      primary: 88,
      secondary: 78,
      tertiary: 68,
      residential: 45,
      livingStreet: 55,
      service: 32,
      pedestrian: 70,
      footway: 40,
      path: 22,
      other: 50,
    },
    transitBonusPerStop: 4,
    maxTransitBonus: 16,
    poiBonusMax: 12,
    poiBonusFullDensity: 2.5,
  },

  incidents: {
    halfLifeDays: 180,
    maxImpact: 0.9,
    sourceConfidence: { sample: 0.3, official: 0.85, crowd: 0.55 },
    noneRecordedConfidence: 0.45,
  },

  isolation: {
    mainRoadFreeMeters: 40,
    mainRoadFarMeters: 250,
    maxMainRoadPenalty: 40,
    deadEndPenalty: 15,
    parkPenalty: 10,
    roadClassPenalty: { path: 20, footway: 10, livingStreet: 3, service: 5 },
  },

  safeSpots: {
    nearMeters: 150,
    farMeters: 1200,
    maxScore: 95,
    minScore: 18,
  },

  confidence: { high: 0.72, medium: 0.45 },

  lowSegment: { criticalScore: 35, maxPenalty: 15 },

  detour: { maxRatio: 1.4, penaltyPerExcessRatio: 60, maxPenalty: 25 },
});

/**
 * Structural checks that cannot be expressed by the type system.
 * Returns human-readable problems; empty array means valid.
 */
export function validateConfig(config: ScoringConfig): string[] {
  const errors: string[] = [];

  for (const timeOfDay of TIME_OF_DAY_KEYS) {
    const weights = config.weights[timeOfDay];
    if (!weights) {
      errors.push(`weights.${timeOfDay} is missing`);
      continue;
    }
    const sum = FACTOR_KEYS.reduce((total, factor) => total + weights[factor], 0);
    if (Math.abs(sum - 1) > 0.001) {
      errors.push(`weights.${timeOfDay} must sum to 1 (got ${sum.toFixed(3)})`);
    }
    for (const factor of FACTOR_KEYS) {
      if (weights[factor] < 0) errors.push(`weights.${timeOfDay}.${factor} must be >= 0`);
    }
  }

  if (config.neutralScore < 0 || config.neutralScore > 100) errors.push('neutralScore must be within 0..100');
  if (config.neutralConfidence < 0 || config.neutralConfidence > 1) {
    errors.push('neutralConfidence must be within 0..1');
  }
  if (!(config.lowSegment.criticalScore > 0)) errors.push('lowSegment.criticalScore must be > 0');
  if (!(config.lowSegment.maxPenalty >= 0)) errors.push('lowSegment.maxPenalty must be >= 0');
  if (!(config.detour.maxRatio >= 1)) errors.push('detour.maxRatio must be >= 1');
  if (!(config.confidence.high > config.confidence.medium)) {
    errors.push('confidence.high must be greater than confidence.medium');
  }
  if (
    !(
      config.timeOfDay.dayStartHour < config.timeOfDay.eveningStartHour &&
      config.timeOfDay.eveningStartHour < config.timeOfDay.lateNightStartHour
    )
  ) {
    errors.push('timeOfDay hours must be ascending');
  }
  if (!(config.isolation.mainRoadFarMeters > config.isolation.mainRoadFreeMeters)) {
    errors.push('isolation.mainRoadFarMeters must be greater than mainRoadFreeMeters');
  }
  if (!(config.safeSpots.farMeters > config.safeSpots.nearMeters)) {
    errors.push('safeSpots.farMeters must be greater than nearMeters');
  }

  return errors;
}

const defaultConfigErrors = validateConfig(DEFAULT_SCORING_CONFIG);
if (defaultConfigErrors.length > 0) {
  throw new Error(`Invalid default scoring config: ${defaultConfigErrors.join('; ')}`);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

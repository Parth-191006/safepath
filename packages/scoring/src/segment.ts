import { DEFAULT_SCORING_CONFIG, type ScoringConfig } from './config';
import {
  scoreActivity,
  scoreFootfall,
  scoreIncidents,
  scoreIsolation,
  scoreLighting,
  scoreSafeSpots,
} from './factors';
import { round1, round2 } from './math';
import type { FactorScore, SegmentFeatures, SegmentScore, TimeOfDay } from './types';

export function scoreSegmentFactors(features: SegmentFeatures, config: ScoringConfig): FactorScore[] {
  return [
    scoreLighting(features, config),
    scoreActivity(features, config),
    scoreFootfall(features, config),
    scoreIncidents(features, config),
    scoreIsolation(features, config),
    scoreSafeSpots(features, config),
  ];
}

/**
 * Segment score = weighted mean of the six factor scores for the current
 * time-of-day profile. Dividing by the weight sum (instead of assuming 1)
 * keeps the result stable if a config is mid-edit.
 */
export function scoreSegment(
  features: SegmentFeatures,
  timeOfDay: TimeOfDay,
  config: ScoringConfig = DEFAULT_SCORING_CONFIG,
): SegmentScore {
  const weights = config.weights[timeOfDay];
  const factors = scoreSegmentFactors(features, config);

  let weightedScore = 0;
  let weightedConfidence = 0;
  let weightSum = 0;
  for (const factor of factors) {
    const weight = weights[factor.factor];
    weightedScore += factor.score * weight;
    weightedConfidence += factor.confidence * weight;
    weightSum += weight;
  }
  if (!(weightSum > 0)) throw new Error(`No factor weights configured for timeOfDay "${timeOfDay}"`);

  return {
    segmentId: features.id,
    lengthMeters: features.lengthMeters,
    score: round1(weightedScore / weightSum),
    confidence: round2(weightedConfidence / weightSum),
    factors,
  };
}

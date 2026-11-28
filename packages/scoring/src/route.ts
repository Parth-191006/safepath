import { DEFAULT_SCORING_CONFIG, type ScoringConfig } from './config';
import { describeSegment } from './format';
import { clampScore, round1, round2 } from './math';
import { scoreSegment } from './segment';
import type {
  ConfidenceLevel,
  RouteCandidate,
  RouteDrivers,
  RouteScore,
  SegmentScore,
  TimeOfDay,
} from './types';

export interface RouteScoringOptions {
  timeOfDay: TimeOfDay;
  config?: ScoringConfig;
  /**
   * Travel time of the fastest candidate in the same comparison. Defaults to
   * this route's own duration (a route compared only to itself is never a detour).
   */
  fastestDurationMinutes?: number;
}

function confidenceLevelFor(confidence: number, config: ScoringConfig): ConfidenceLevel {
  if (confidence >= config.confidence.high) return 'high';
  if (confidence >= config.confidence.medium) return 'medium';
  return 'low';
}

/**
 * Route score = length-weighted mean of segment scores
 *   − penalty for the single worst stretch (a short bad lane still matters)
 *   − detour penalty when the route is far longer than the fastest option.
 */
export function scoreRoute(route: RouteCandidate, options: RouteScoringOptions): RouteScore {
  const config = options.config ?? DEFAULT_SCORING_CONFIG;
  if (route.segments.length === 0) throw new Error(`Route "${route.id}" has no segments to score`);

  const lengthMeters = route.segments.reduce((total, segment) => total + segment.lengthMeters, 0);
  if (!(lengthMeters > 0)) throw new Error(`Route "${route.id}" has zero total length`);

  const segmentScores = route.segments.map((segment) => scoreSegment(segment, options.timeOfDay, config));

  const weighted = (pick: (segment: SegmentScore) => number): number =>
    segmentScores.reduce((total, segment) => total + pick(segment) * segment.lengthMeters, 0) / lengthMeters;

  const rawScore = round1(weighted((segment) => segment.score));
  const confidence = round2(weighted((segment) => segment.confidence));

  const worst = segmentScores.reduce((lowest, segment) => (segment.score < lowest.score ? segment : lowest));
  const { criticalScore, maxPenalty } = config.lowSegment;
  const lowSegmentPenalty =
    worst.score < criticalScore ? round1(Math.min(maxPenalty, maxPenalty * (1 - worst.score / criticalScore))) : 0;

  const score = clampScore(round1(rawScore - lowSegmentPenalty));

  const fastestDuration = options.fastestDurationMinutes ?? route.durationMinutes;
  const extraMinutes = round1(Math.max(0, route.durationMinutes - fastestDuration));
  const extraRatio = fastestDuration > 0 ? route.durationMinutes / fastestDuration : 1;
  const detourPenalty =
    extraRatio > config.detour.maxRatio
      ? round1(
          Math.min(config.detour.maxPenalty, (extraRatio - config.detour.maxRatio) * config.detour.penaltyPerExcessRatio),
        )
      : 0;

  let litLength = 0;
  let surveyedLitLength = 0;
  let openPoiTotal = 0;
  let segmentsWithPoiData = 0;
  let incidentCount = 0;
  let nearestSafeSpot: number | null = null;

  for (const segment of route.segments) {
    if (segment.lit === 'yes') {
      litLength += segment.lengthMeters;
      surveyedLitLength += segment.lengthMeters;
    } else if (segment.lit === 'no') {
      surveyedLitLength += segment.lengthMeters;
    }
    if (segment.openPoiCount !== null) {
      openPoiTotal += segment.openPoiCount;
      segmentsWithPoiData += 1;
    }
    if (segment.incidents !== null) incidentCount += segment.incidents.length;
    if (segment.nearestSafeSpotMeters !== null) {
      nearestSafeSpot =
        nearestSafeSpot === null
          ? segment.nearestSafeSpotMeters
          : Math.min(nearestSafeSpot, segment.nearestSafeSpotMeters);
    }
  }

  const drivers: RouteDrivers = {
    litFraction: surveyedLitLength > 0 ? round2(litLength / surveyedLitLength) : null,
    litDataCoverage: round2(surveyedLitLength / lengthMeters),
    openPoiTotal: segmentsWithPoiData > 0 ? openPoiTotal : null,
    nearestSafeSpotMeters: nearestSafeSpot === null ? null : Math.round(nearestSafeSpot),
    incidentCount,
    worstSegment: {
      segmentId: worst.segmentId,
      lengthMeters: Math.round(worst.lengthMeters),
      score: worst.score,
      reason: describeSegment(worst),
    },
  };

  return {
    routeId: route.id,
    ...(route.name === undefined ? {} : { name: route.name }),
    score,
    rawScore,
    lowSegmentPenalty,
    confidence,
    confidenceLevel: confidenceLevelFor(confidence, config),
    durationMinutes: round1(route.durationMinutes),
    lengthMeters: Math.round(lengthMeters),
    extraMinutes,
    extraRatio: round2(extraRatio),
    detourPenalty,
    effectiveScore: clampScore(round1(score - detourPenalty)),
    drivers,
    segmentScores,
  };
}

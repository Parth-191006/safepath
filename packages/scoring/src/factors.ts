/**
 * One function per safety factor. Every function is pure: it reads
 * SegmentFeatures + config and returns a score, a confidence and a short note.
 *
 * Convention: missing data yields `neutralScore` and `neutralConfidence`.
 * A *low but known* value (no lamps, no shops) yields a low score with decent
 * confidence. That split is the whole honesty story of this engine.
 */
import type { ScoringConfig } from './config';
import { clamp01, clampScore, lerp, round1, round2 } from './math';
import type { FactorKey, FactorScore, SegmentFeatures } from './types';

function neutral(cfg: ScoringConfig, factor: FactorKey, note: string): FactorScore {
  return { factor, score: cfg.neutralScore, confidence: cfg.neutralConfidence, note };
}

/**
 * Street lighting: OSM `lit` tag, corroborated by mapped lamp density, dimmed by
 * verified broken-light reports.
 */
export function scoreLighting(features: SegmentFeatures, cfg: ScoringConfig): FactorScore {
  const c = cfg.lighting;
  const reports = Math.max(0, Math.trunc(features.darknessReports));
  const reportPenalty = Math.min(c.maxDarknessPenalty, reports * c.darknessReportPenalty);

  const lampScore =
    features.lampDensityPer100m === null
      ? null
      : lerp(c.lampMinScore, c.lampMaxScore, features.lampDensityPer100m / c.fullLampDensityPer100m);

  let score: number;
  let confidence: number;
  let note: string;

  if (features.lit === 'yes' || features.lit === 'no') {
    const tagScore = features.lit === 'yes' ? c.litYesScore : c.litNoScore;
    // 70/30: the surveyed tag is the primary evidence, lamps only adjust it.
    score = lampScore === null ? tagScore : 0.7 * tagScore + 0.3 * lampScore;
    confidence = 0.85;
    note = features.lit === 'yes' ? 'OpenStreetMap tags this stretch as lit' : 'OpenStreetMap tags this stretch as unlit';
  } else if (lampScore !== null) {
    score = lampScore;
    confidence = c.lampConfidence;
    note = 'lit tag missing; estimated from mapped street lamps';
  } else {
    return neutral(cfg, 'lighting', 'no lighting data for this stretch');
  }

  score = clampScore(score - reportPenalty);
  if (reports > 0) {
    // Reports both lower the score and raise confidence: we now know something.
    confidence = clamp01(confidence + Math.min(0.15, reports * 0.05));
    note += `, ${reports} broken-light report${reports === 1 ? '' : 's'}`;
  }

  return { factor: 'lighting', score: round1(score), confidence: round2(confidence), note };
}

/** Nearby open businesses and public places — the "is anyone around?" signal users understand best. */
export function scoreActivity(features: SegmentFeatures, cfg: ScoringConfig): FactorScore {
  const c = cfg.activity;
  const density = features.poiDensityPer100m;
  if (density === null) return neutral(cfg, 'activity', 'no business/POI data');

  const score = lerp(c.minScore, c.maxScore, density / c.fullDensityPer100m);
  return {
    factor: 'activity',
    score: round1(clampScore(score)),
    // Opening hours are missing on many OSM POIs, so this is good-but-not-perfect evidence.
    confidence: 0.65,
    note: `${round1(Math.max(0, density))} open places per 100 m`,
  };
}

/** Crowd/footfall proxy: road class, nearby transit stops and POI density. */
export function scoreFootfall(features: SegmentFeatures, cfg: ScoringConfig): FactorScore {
  const c = cfg.footfall;
  let score = c.roadClassScore[features.roadClass] ?? c.roadClassScore.other;
  let confidence = 0.55;
  const notes = [`${features.roadClass} road`];

  if (features.transitStopsNearby !== null) {
    score += Math.min(c.maxTransitBonus, features.transitStopsNearby * c.transitBonusPerStop);
    confidence += 0.15;
    if (features.transitStopsNearby > 0) notes.push(`${features.transitStopsNearby} transit stop(s) nearby`);
  }
  if (features.poiDensityPer100m !== null) {
    score += c.poiBonusMax * clamp01(features.poiDensityPer100m / c.poiBonusFullDensity);
    confidence += 0.15;
  }

  return {
    factor: 'footfall',
    score: round1(clampScore(score)),
    confidence: round2(clamp01(confidence)),
    note: notes.join(', '),
  };
}

/**
 * Past incidents with exponential time decay: weight = severity * 0.5^(daysAgo / halfLife).
 * Total impact saturates at `maxImpact`, so no single record can zero a road.
 */
export function scoreIncidents(features: SegmentFeatures, cfg: ScoringConfig): FactorScore {
  const c = cfg.incidents;
  if (features.incidents === null) return neutral(cfg, 'incidents', 'no incident data for this stretch');
  if (features.incidents.length === 0) {
    return {
      factor: 'incidents',
      score: 100,
      confidence: c.noneRecordedConfidence,
      note: 'no incidents recorded nearby',
    };
  }

  let impact = 0;
  let confidence = 0;
  for (const incident of features.incidents) {
    const decay = Math.pow(0.5, Math.max(0, incident.daysAgo) / c.halfLifeDays);
    impact += clamp01(incident.severity) * decay;
    confidence = Math.max(confidence, c.sourceConfidence[incident.source] ?? c.sourceConfidence.crowd);
  }
  impact = Math.min(c.maxImpact, impact);

  return {
    factor: 'incidents',
    score: round1(clampScore(100 * (1 - impact))),
    confidence: round2(clamp01(confidence)),
    note: `${features.incidents.length} recorded incident(s), weighted by how recent they are`,
  };
}

/**
 * Isolation: distance from through traffic, dead ends, parks/construction, and
 * paths with no passing traffic.
 */
export function scoreIsolation(features: SegmentFeatures, cfg: ScoringConfig): FactorScore {
  const c = cfg.isolation;
  let score = 100;
  const notes: string[] = [];

  const mainRoadDistance = features.distanceToMainRoadMeters;
  if (mainRoadDistance !== null) {
    const t = clamp01((mainRoadDistance - c.mainRoadFreeMeters) / (c.mainRoadFarMeters - c.mainRoadFreeMeters));
    score -= t * c.maxMainRoadPenalty;
    if (t > 0.5) notes.push(`${Math.round(mainRoadDistance)} m from a main road`);
  }
  if (features.isDeadEnd === true) {
    score -= c.deadEndPenalty;
    notes.push('dead-end lane');
  }
  if (features.nearParkOrConstruction === true) {
    score -= c.parkPenalty;
    notes.push('next to a park or construction site');
  }
  const classPenalty = c.roadClassPenalty[features.roadClass] ?? 0;
  if (classPenalty > 0) {
    score -= classPenalty;
    notes.push(`${features.roadClass} with no through traffic`);
  }

  let confidence: number;
  if (mainRoadDistance !== null) {
    confidence = 0.8;
  } else {
    // The dominant signal is missing, so pull the estimate halfway to neutral
    // instead of trusting "nothing bad observed" as "not isolated".
    score = cfg.neutralScore + (score - cfg.neutralScore) * 0.5;
    confidence = notes.length > 0 ? 0.45 : cfg.neutralConfidence;
  }

  return {
    factor: 'isolation',
    score: round1(clampScore(score)),
    confidence: round2(confidence),
    note: notes.length > 0 ? notes.join(', ') : 'no isolation warnings for this stretch',
  };
}

/** Proximity to somewhere a person can get help: police, hospital, pharmacy, petrol pump, 24x7 shop. */
export function scoreSafeSpots(features: SegmentFeatures, cfg: ScoringConfig): FactorScore {
  const c = cfg.safeSpots;
  const distance = features.nearestSafeSpotMeters;
  if (distance === null) return neutral(cfg, 'safeSpots', 'no safe-spot data');

  const t = clamp01((distance - c.nearMeters) / (c.farMeters - c.nearMeters));
  return {
    factor: 'safeSpots',
    score: round1(clampScore(lerp(c.maxScore, c.minScore, t))),
    confidence: 0.7,
    note: `nearest safe spot ${Math.round(distance)} m away`,
  };
}

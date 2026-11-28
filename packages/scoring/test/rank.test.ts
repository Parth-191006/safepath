import { describe, expect, it } from 'vitest';
import { scoreAndRankRoutes, type RouteCandidate } from '../src/index';
import { balancedRoute, fastUnsafeRoute, litMainRoad, safeRoute } from './fixtures';

const threeRoutes = [fastUnsafeRoute, safeRoute, balancedRoute];

describe('scoreAndRankRoutes', () => {
  it('returns three routes labelled safest → fastest, ordered by safety', () => {
    const ranked = scoreAndRankRoutes(threeRoutes, 'lateNight');
    expect(ranked).toHaveLength(3);
    expect(ranked.map((route) => route.label)).toEqual(['safest', 'balanced', 'fastest']);
    for (let index = 1; index < ranked.length; index += 1) {
      expect(ranked[index - 1]!.effectiveScore).toBeGreaterThanOrEqual(ranked[index]!.effectiveScore);
    }
  });

  it('labels the quickest route as fastest and the top safety score as safest', () => {
    const ranked = scoreAndRankRoutes(threeRoutes, 'day');
    const fastest = ranked.find((route) => route.label === 'fastest');
    const safest = ranked.find((route) => route.label === 'safest');
    expect(fastest?.routeId).toBe(fastUnsafeRoute.id);
    expect(fastest?.durationMinutes).toBe(Math.min(...threeRoutes.map((route) => route.durationMinutes)));
    expect(safest?.routeId).toBe(safeRoute.id);
  });

  it('reports extra minutes relative to the fastest route', () => {
    const ranked = scoreAndRankRoutes(threeRoutes, 'evening');
    const fastest = ranked.find((route) => route.label === 'fastest');
    expect(fastest?.extraMinutes).toBe(0);
    for (const route of ranked) {
      expect(route.extraMinutes).toBeCloseTo(route.durationMinutes - (fastest?.durationMinutes ?? 0), 5);
    }
  });

  it('lets safety beat speed at night but not always by day', () => {
    const night = scoreAndRankRoutes(threeRoutes, 'lateNight');
    const day = scoreAndRankRoutes(threeRoutes, 'day');
    expect(night[0]!.routeId).toBe(safeRoute.id);
    // The unsafe shortcut is faster; by day the weighted mix still reflects that.
    expect(day.find((route) => route.label === 'safest')?.score).toBeGreaterThan(
      day.find((route) => route.label === 'fastest')?.score ?? 0,
    );
  });

  it('penalises a route more than 40% longer than the fastest', () => {
    const plain: RouteCandidate = {
      id: 'base',
      durationMinutes: 10,
      segments: [litMainRoad],
    };
    const longDetour: RouteCandidate = { ...plain, id: 'long', durationMinutes: 16 };
    const ranked = scoreAndRankRoutes([plain, longDetour], 'day');
    const long = ranked.find((route) => route.routeId === 'long');
    expect(long?.detourPenalty).toBeGreaterThan(0);
    expect(long?.effectiveScore).toBe(long!.score - long!.detourPenalty);
    expect(ranked[0]!.routeId).toBe('base');
  });

  it('still shows routes that were penalised for being long', () => {
    const ranked = scoreAndRankRoutes(threeRoutes, 'lateNight');
    const fastest = ranked.find((route) => route.label === 'fastest');
    expect(fastest?.detourPenalty).toBe(0);
    expect(fastest?.warnings.length).toBeGreaterThan(0);
  });

  it('writes a plain-language reason with time, lighting and open shops', () => {
    const ranked = scoreAndRankRoutes(threeRoutes, 'lateNight');
    const safest = ranked.find((route) => route.label === 'safest');
    expect(safest?.reason).toMatch(/\+\d+ min/);
    expect(safest?.reason).toMatch(/% of the road is lit/);
    expect(safest?.reason).toMatch(/open shops? nearby/);
  });

  it('explains a stretch that dragged the score down', () => {
    const ranked = scoreAndRankRoutes(threeRoutes, 'lateNight');
    const fastest = ranked.find((route) => route.label === 'fastest');
    expect(fastest?.warnings.some((warning) => warning.includes('stretch'))).toBe(true);
  });

  it('never calls a slower route fastest when one route is both safest and fastest', () => {
    const quickestAndSafest: RouteCandidate = { id: 'both', durationMinutes: 10, segments: [litMainRoad] };
    const slower: RouteCandidate = { id: 'slower', durationMinutes: 12, segments: [litMainRoad] };
    const ranked = scoreAndRankRoutes([quickestAndSafest, slower], 'day');

    expect(ranked.find((route) => route.routeId === 'both')?.label).toBe('safest');
    expect(ranked.some((route) => route.label === 'fastest')).toBe(false);
    expect(ranked.map((route) => route.label)).toEqual(['safest', 'balanced']);
  });

  it('handles a single candidate without inventing alternatives', () => {
    const ranked = scoreAndRankRoutes([safeRoute], 'day');
    expect(ranked).toHaveLength(1);
    expect(ranked[0]!.label).toBe('safest');
    expect(ranked[0]!.extraMinutes).toBe(0);
    expect(ranked[0]!.reason).toMatch(/^fastest route/);
  });

  it('handles two candidates', () => {
    const ranked = scoreAndRankRoutes([safeRoute, fastUnsafeRoute], 'day');
    expect(ranked).toHaveLength(2);
    expect(new Set(ranked.map((route) => route.label)).size).toBe(2);
  });

  it('returns nothing for an empty candidate list', () => {
    expect(scoreAndRankRoutes([], 'day')).toEqual([]);
  });

  it('is deterministic across repeated runs', () => {
    expect(JSON.stringify(scoreAndRankRoutes(threeRoutes, 'lateNight'))).toBe(
      JSON.stringify(scoreAndRankRoutes(threeRoutes, 'lateNight')),
    );
  });
});

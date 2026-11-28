import { describe, expect, it } from 'vitest';
import { parseBbox } from '../src/bbox';
import {
  centroidOf,
  distancePointToSegmentMeters,
  haversineMeters,
  interpolate,
  lineLengthMeters,
  midpointOfLine,
  splitLine,
  type LatLon,
} from '../src/geo';

describe('haversineMeters', () => {
  it('matches the known length of one degree of latitude within 0.5%', () => {
    const distance = haversineMeters({ lat: 20, lon: 73.79 }, { lat: 21, lon: 73.79 });
    expect(distance).toBeGreaterThan(110_000);
    expect(distance).toBeLessThan(112_500);
  });

  it('is zero for the same point', () => {
    expect(haversineMeters({ lat: 19.9975, lon: 73.7898 }, { lat: 19.9975, lon: 73.7898 })).toBe(0);
  });
});

describe('splitLine', () => {
  const line: LatLon[] = [
    { lat: 19.99, lon: 73.78 },
    { lat: 19.99, lon: 73.784 },
  ];

  it('cuts a polyline into chunks no longer than the limit', () => {
    const total = lineLengthMeters(line);
    const chunks = splitLine(line, 100);
    expect(chunks.length).toBe(Math.ceil(total / 100));
    for (const chunk of chunks) {
      expect(lineLengthMeters(chunk)).toBeLessThanOrEqual(100.01);
    }
  });

  it('preserves total length', () => {
    const total = lineLengthMeters(line);
    const chunks = splitLine(line, 75);
    const sum = chunks.reduce((accumulator, chunk) => accumulator + lineLengthMeters(chunk), 0);
    expect(sum).toBeCloseTo(total, 1);
  });

  it('returns nothing for a single-point or zero-length line', () => {
    expect(splitLine([{ lat: 19.99, lon: 73.78 }], 75)).toEqual([]);
    expect(splitLine([], 75)).toEqual([]);
  });

  it('handles a polyline with a corner', () => {
    const corner: LatLon[] = [
      { lat: 19.99, lon: 73.78 },
      { lat: 19.99, lon: 73.781 },
      { lat: 19.991, lon: 73.781 },
    ];
    const chunks = splitLine(corner, 60);
    const sum = chunks.reduce((accumulator, chunk) => accumulator + lineLengthMeters(chunk), 0);
    expect(sum).toBeCloseTo(lineLengthMeters(corner), 1);
    for (const chunk of chunks) expect(chunk.length).toBeGreaterThanOrEqual(2);
  });
});

describe('distancePointToSegmentMeters', () => {
  const a: LatLon = { lat: 20, lon: 73.79 };
  const b: LatLon = { lat: 20, lon: 73.8 };

  it('measures a perpendicular offset', () => {
    const point: LatLon = { lat: 20.00009, lon: 73.795 };
    expect(distancePointToSegmentMeters(point, a, b)).toBeCloseTo(9.95, 0);
  });

  it('clamps to the nearest endpoint beyond the segment', () => {
    const beyond: LatLon = { lat: 20, lon: 73.8001 };
    const distance = distancePointToSegmentMeters(beyond, a, b);
    expect(distance).toBeGreaterThan(9);
    expect(distance).toBeLessThan(15);
  });

  it('returns the distance to a degenerate segment', () => {
    const point: LatLon = { lat: 20.0001, lon: 73.79 };
    expect(distancePointToSegmentMeters(point, a, a)).toBeCloseTo(11.06, 0);
  });
});

describe('midpointOfLine and centroidOf', () => {
  it('walks to half the length, not the average vertex', () => {
    const line: LatLon[] = [
      { lat: 19.99, lon: 73.78 },
      { lat: 19.99, lon: 73.79 },
      { lat: 19.99, lon: 73.80 },
    ];
    const midpoint = midpointOfLine(line);
    expect(midpoint.lon).toBeCloseTo(73.79, 3);
  });

  it('averages vertices for a centroid', () => {
    const centroid = centroidOf([
      { lat: 20, lon: 73.8 },
      { lat: 20.002, lon: 73.802 },
    ]);
    expect(centroid.lat).toBeCloseTo(20.001, 6);
    expect(centroid.lon).toBeCloseTo(73.801, 6);
  });

  it('interpolates between points', () => {
    expect(interpolate({ lat: 0, lon: 0 }, { lat: 10, lon: 20 }, 0.5)).toEqual({ lat: 5, lon: 10 });
  });
});

describe('parseBbox', () => {
  it('parses south,west,north,east', () => {
    expect(parseBbox('19.93,73.72,20.06,73.87')).toEqual({
      south: 19.93,
      west: 73.72,
      north: 20.06,
      east: 73.87,
    });
  });

  it('rejects malformed, inverted or out-of-range boxes', () => {
    expect(parseBbox('19.93,73.72,20.06')).toBeNull();
    expect(parseBbox('20.06,73.72,19.93,73.87')).toBeNull();
    expect(parseBbox('19.93,73.87,20.06,73.72')).toBeNull();
    expect(parseBbox('19.93,73.72,20.06,999')).toBeNull();
    expect(parseBbox('north,south,east,west')).toBeNull();
  });
});

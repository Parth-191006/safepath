import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIncidentFile } from '../src/ingest/incidentFile';
import { REPO_ROOT } from '../src/paths';

const samplePath = resolve(REPO_ROOT, 'data/sample/incidents-nashik.sample.json');

describe('incident file parsing', () => {
  it('accepts the shipped SAMPLE file and labels it as sample data', () => {
    const parsed = parseIncidentFile(JSON.parse(readFileSync(samplePath, 'utf8')));
    expect(parsed.city).toBe('nashik');
    expect(parsed.provenance).toContain('SAMPLE');
    expect(parsed.points.length).toBeGreaterThanOrEqual(5);
    expect(parsed.points.every((point) => point.source === 'sample')).toBe(true);
    expect(parsed.points.every((point) => point.severity >= 0 && point.severity <= 1)).toBe(true);
  });

  it('rejects severity outside 0..1', () => {
    const bad = {
      city: 'nashik',
      provenance: 'test',
      points: [
        {
          id: 'x',
          kind: 'harassment',
          severity: 2,
          lat: 19.99,
          lon: 73.79,
          occurredAt: '2026-10-01T00:00:00Z',
          source: 'sample',
        },
      ],
    };
    expect(() => parseIncidentFile(bad)).toThrow(/severity/);
  });

  it('rejects a missing provenance and an empty point list', () => {
    expect(() => parseIncidentFile({ city: 'nashik', points: [] })).toThrow(/provenance|points/);
  });

  it('rejects an unknown source so unverified data cannot masquerade as official', () => {
    const bad = {
      city: 'nashik',
      provenance: 'test',
      points: [
        {
          id: 'x',
          kind: 'theft',
          severity: 0.4,
          lat: 19.99,
          lon: 73.79,
          occurredAt: '2026-10-01T00:00:00Z',
          source: 'twitter',
        },
      ],
    };
    expect(() => parseIncidentFile(bad)).toThrow(/source/);
  });
});

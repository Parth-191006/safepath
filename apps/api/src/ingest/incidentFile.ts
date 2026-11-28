import { z } from 'zod';

/**
 * Incident import format, deliberately source-agnostic: the same file shape can
 * carry seeded sample points today and NCRB / police / news-derived points later.
 * `source` is required and `provenance` is required, so imported data can never
 * silently look like verified ground truth.
 */
export const incidentPointSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  severity: z.number().min(0).max(1),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  occurredAt: z.string().datetime({ offset: true }),
  source: z.enum(['sample', 'official', 'crowd']),
  verified: z.boolean().optional(),
  note: z.string().max(500).optional(),
});

export const incidentFileSchema = z.object({
  city: z.string().min(1),
  provenance: z.string().min(1),
  points: z.array(incidentPointSchema).min(1),
});

export type IncidentFile = z.infer<typeof incidentFileSchema>;
export type IncidentPoint = z.infer<typeof incidentPointSchema>;

export function parseIncidentFile(raw: unknown): IncidentFile {
  const result = incidentFileSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid incident file — ${problems}`);
  }
  return result.data;
}

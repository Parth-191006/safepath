import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { City } from '../city';
import { isPostgresConfigured } from '../db/pg';
import { PostgresReportRepository, REPORT_KINDS } from '../db/reports';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const reportSchema = z
  .object({
    kind: z.enum(REPORT_KINDS),
    segmentId: z.string().trim().min(1).max(120).optional(),
    severity: z.number().min(0).max(1).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    note: z.string().trim().max(280).optional(),
  })
  // A location is useful or absent, never half-given.
  .refine((value) => (value.lat === undefined) === (value.lon === undefined), {
    message: 'send lat and lon together, or neither',
    path: ['location'],
  });

export interface ReportsRouterDependencies {
  city: City;
  /** Injectable clock so tests and scripts never depend on wall time. */
  now?: () => Date;
}

/**
 * Crowdsourced reports: the one feature stored in Prisma Postgres.
 *
 * Reports are the app's only public write path, so the failure modes are explicit:
 * no DATABASE_URL is a 503 that says nothing was saved, an unreachable database is
 * a 503 for the same reason, and only a real INSERT row earns a 201.
 */
export function createReportsRouter({ city, now = () => new Date() }: ReportsRouterDependencies): Router {
  const router = Router();

  router.use((_req: Request, res: Response, next: NextFunction) => {
    // Somebody's account of being harassed is never cacheable.
    res.setHeader('cache-control', 'no-store');
    next();
  });

  router.post('/reports', async (req: Request, res: Response) => {
    if (!isPostgresConfigured()) {
      res.status(503).json({
        error: 'reports_unavailable',
        message: 'Reports are not being saved: DATABASE_URL is not configured on the API. Nothing was recorded.',
      });
      return;
    }

    const parsed = reportSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_report',
        issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'report'}: ${issue.message}`),
      });
      return;
    }

    const repository = PostgresReportRepository.fromEnv();
    if (!repository) {
      res.status(503).json({ error: 'reports_unavailable', message: 'Reports are not being saved. Nothing was recorded.' });
      return;
    }

    try {
      const report = await repository.create(
        {
          city: city.id,
          segmentId: parsed.data.segmentId ?? null,
          kind: parsed.data.kind,
          severity: parsed.data.severity ?? null,
          lat: parsed.data.lat ?? null,
          lon: parsed.data.lon ?? null,
          note: parsed.data.note && parsed.data.note.length > 0 ? parsed.data.note : null,
        },
        now(),
      );
      res.status(201).json({ report });
    } catch (error) {
      console.error('[reports] write failed', error);
      res.status(503).json({
        error: 'reports_unavailable',
        message: 'The reports database did not accept the write. Nothing was recorded — try again shortly.',
      });
    }
  });

  /** Newest first. An empty result is a normal answer, not an error. */
  router.get('/reports', async (req: Request, res: Response) => {
    if (!isPostgresConfigured()) {
      res.status(503).json({
        error: 'reports_unavailable',
        message: 'Reports are not being loaded: DATABASE_URL is not configured on the API.',
      });
      return;
    }

    const repository = PostgresReportRepository.fromEnv();
    if (!repository) {
      res.status(503).json({ error: 'reports_unavailable', message: 'Reports are not being loaded.' });
      return;
    }

    const requestedLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : Number.NaN;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(MAX_LIMIT, Math.max(1, Math.trunc(requestedLimit)))
      : DEFAULT_LIMIT;
    const segmentId =
      typeof req.query.segmentId === 'string' && req.query.segmentId.trim().length > 0
        ? req.query.segmentId.trim().slice(0, 120)
        : null;

    try {
      const reports = await repository.list({ city: city.id, segmentId, limit });
      res.json({ city: city.id, count: reports.length, reports });
    } catch (error) {
      console.error('[reports] read failed', error);
      res.status(503).json({
        error: 'reports_unavailable',
        message: 'The reports database could not be read — try again shortly.',
      });
    }
  });

  return router;
}
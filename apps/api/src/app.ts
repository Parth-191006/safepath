import express, { type NextFunction, type Request, type Response } from 'express';
import { createAuthRouter, resolvePepper } from './auth/router';
import type { CodeSender } from './auth/sender';
import type { Bbox } from './bbox';
import { parseBbox } from './bbox';
import type { City } from './city';
import type { Database } from './db/database';
import { SqliteIncidentRepository } from './db/incidents';
import { SqliteSafeSpotRepository } from './db/safeSpots';
import { SqliteSegmentRepository, toSegmentFeatures } from './db/segments';
import { createGeocodeHandler } from './geocode';
import { createRoutesHandler } from './routing/handler';
import { createContactRouter } from './contacts/router';
import { createReportsRouter } from './reports/router';
import { createNotifierFromEnv, type AlertNotifier } from './sos/notifier';
import { createPushSenderFromEnv, type PushSender } from './sos/push';
import { createSosRouter, limitsFromEnv, type SosRouterDependencies } from './sos/router';
import { createShareRouter } from './sos/share';
import { createTwilioWebhookRouter } from './sos/webhook';
import { CityNetworkStore } from './routing/network';

export interface AppDependencies {
  db: Database;
  city: City;
  /** Injectable clock so tests never depend on wall time. */
  now?: () => Date;
  /** Shared graph cache; the server builds one at boot so the first request is fast. */
  networkStore?: CityNetworkStore;
  /** Injectable so tests never talk to a real SMS provider. */
  notifier?: AlertNotifier;
  /** Injectable so tests never talk to a real push service. */
  pushSender?: PushSender;
  /** Public VAPID key exposed to the browser for subscribing. */
  vapidPublicKey?: string;
  /** SOS window and rate caps; defaults come from SOS_TTL_MINUTES / SOS_MAX_PER_HOUR. */
  sosLimits?: SosRouterDependencies['limits'];
  /** Sign-in code delivery; tests inject a fake, production reads env. */
  codeSender?: CodeSender;
  /** True only for development delivery, where the code is echoed back. */
  exposeCode?: boolean;
  /** HMAC pepper for sign-in codes. */
  authPepper?: string;
}

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 5000;

/**
 * Origins allowed to call this API from a browser context other than its own.
 *
 * The web app is served same-origin behind a proxy, so it needs none of this. The
 * Android build runs inside a WebView, where `http://localhost` is the app's own
 * origin and every API call is cross-origin. Nothing here relaxes authentication:
 * there are no cookies and no ambient credentials, only explicit bearer/device
 * headers the caller must already hold. Unlisted origins get no CORS header and
 * are therefore unreadable to their scripts, as before.
 */
function allowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const configured = (env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter((origin) => origin.length > 0);
  const defaults = ['http://localhost', 'https://localhost', 'http://localhost:5173', 'http://127.0.0.1:5173'];
  return new Set([...defaults, ...configured]);
}

function applyCors(app: express.Express, origins: Set<string>): void {
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origins.has(origin.replace(/\/$/, ''))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      // Headers are echoed wholesale: callers send device/bearer tokens, not cookies,
      // so there is no credentialed request that a wildcard could over-share.
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Max-Age', '600');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
}

/**
 * Builds the Express app without listening, so tests can drive it directly.
 * Only read endpoints exist in this step; routes, auth, SOS and reports come next.
 */
export function createApp({
  db,
  city,
  now = () => new Date(),
  networkStore,
  notifier = createNotifierFromEnv(),
  pushSender = createPushSenderFromEnv(),
  // The public key is public by definition; the private half never leaves .env.
  vapidPublicKey = process.env.VAPID_PUBLIC_KEY,
  sosLimits,
  codeSender,
  exposeCode = false,
  authPepper,
}: AppDependencies): express.Express {
  const segments = new SqliteSegmentRepository(db);
  const safeSpots = new SqliteSafeSpotRepository(db);
  const incidents = new SqliteIncidentRepository(db);
  const store = networkStore ?? new CityNetworkStore(db);

  const app = express();
  app.disable('x-powered-by');
  applyCors(app, allowedOrigins());
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      version: '0.1.0',
      city: { id: city.id, name: city.name, state: city.state, timeZone: city.timeZone },
      data: {
        segments: segments.count(city.id),
        safeSpots: safeSpots.count(city.id),
        incidents: incidents.count(city.id),
        segmentsIngestedAt: segments.latestIngest(city.id),
        incidentsLatestAt: incidents.latestOccurredAt(city.id),
      },
      time: now().toISOString(),
    });
  });

  /**
   * Segments inside a bbox (defaults to the whole city) so the map can draw the
   * scored street network. Capped so one request cannot pull a whole country.
   */
  app.get('/api/segments', (req: Request, res: Response) => {
    const cityId = typeof req.query.city === 'string' && req.query.city.length > 0 ? req.query.city : city.id;

    let bbox: Bbox = city.bbox;
    if (typeof req.query.bbox === 'string') {
      const parsed = parseBbox(req.query.bbox);
      if (!parsed) {
        res.status(400).json({ error: 'invalid_bbox', message: 'bbox must be south,west,north,east within valid ranges' });
        return;
      }
      bbox = parsed;
    }

    const requestedLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : Number.NaN;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(MAX_LIMIT, Math.max(1, Math.trunc(requestedLimit)))
      : DEFAULT_LIMIT;

    // Fetch one extra row to detect truncation without a second COUNT query.
    const rows = segments.listInBbox(cityId, bbox, limit + 1);
    const truncated = rows.length > limit;
    const page = rows.slice(0, limit);

    res.json({
      city: cityId,
      bbox,
      count: page.length,
      truncated,
      segments: page.map((segment) => ({
        id: segment.id,
        osmWayId: segment.osmWayId,
        geometry: segment.geometry,
        centroid: segment.centroid,
        features: toSegmentFeatures(segment),
      })),
    });
  });

  // Safety-ranked routes. Origin/destination are used for this request only — nothing is stored.
  app.post('/api/routes', createRoutesHandler({ city, store, now }));

  // Same-origin address search: cached, rate-limited, provider-swappable.
  app.get('/api/geocode', createGeocodeHandler({ city }));

  // Trusted contacts + one-tap SOS. Responses are no-store and per-device.
  app.use(
    '/api',
    createSosRouter({ db, city, now, notifier, pushSender, limits: sosLimits ?? limitsFromEnv() }),
  );

  // Invitee side of trusted contacts: invitations, alerts from contacts, push keys.
  app.use(
    '/api',
    createContactRouter({
      db,
      now,
      pushSender,
      ...(vapidPublicKey ? { vapidPublicKey } : {}),
    }),
  );

  // Sign-in with a one-time code, and the public read-only SOS share link.
  app.use(
    '/api',
    createAuthRouter({
      db,
      now,
      ...(codeSender ? { sender: codeSender } : {}),
      exposeCode,
      pepper: authPepper ?? resolvePepper().pepper,
    }),
  );
  app.use('/api', createShareRouter({ db, now }));

  // Carrier delivery callbacks, verified against the Twilio auth token.
  app.use('/api', createTwilioWebhookRouter({ db }));

  // Crowdsourced reports — the one feature stored in Prisma Postgres.
  app.use('/api', createReportsRouter({ city, now }));

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // Malformed JSON bodies are a client error, not a 500.
    const status = (error as { status?: number; statusCode?: number }).status ?? (error as { statusCode?: number }).statusCode;
    if (status === 400) {
      res.status(400).json({ error: 'invalid_json' });
      return;
    }
    console.error('[api] unhandled error', error);
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

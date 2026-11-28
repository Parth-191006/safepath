import { createApp } from './app';
import { loadCity } from './city';
import { migrate, openDatabase } from './db/database';
import { SqliteSegmentRepository } from './db/segments';
import { loadDotEnv } from './env';
import { resolveDbPath } from './paths';
import { resolvePepper } from './auth/router';
import { createCodeSender } from './auth/sender';
import { CityNetworkStore } from './routing/network';
import { createNotifierFromEnv } from './sos/notifier';

loadDotEnv();

const city = loadCity();
const dbPath = resolveDbPath();
const db = openDatabase(dbPath);
migrate(db);

/** PORT=0 (set by some runners) means "any free port" — never what a dev server wants, so fall back. */
function parsePort(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65_536 ? parsed : 4000;
}

const port = parsePort(process.env.PORT);
const networkStore = new CityNetworkStore(db);
const notifier = createNotifierFromEnv();
const codes = createCodeSender();
const pepper = resolvePepper();
const app = createApp({
  db,
  city,
  networkStore,
  notifier,
  codeSender: codes.sender,
  exposeCode: codes.exposeCode,
  authPepper: pepper.pepper,
});

const server = app.listen(port, () => {
  const segmentCount = new SqliteSegmentRepository(db).count(city.id);
  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;
  console.log(`SafePath API listening on http://localhost:${boundPort}`);
  console.log(`  city: ${city.name}, ${city.state} (${city.timeZone})`);
  console.log(`  db:   ${dbPath} — ${segmentCount} segments`);
  // Say plainly at boot whether SOS can reach anyone. Silence would be worse:
  // a one-tap button that cannot alert is exactly what this step must avoid.
  console.log(
    notifier.configured()
      ? `  SOS: ${notifier.channel} alerts enabled`
      : '  SOS: no alert channel configured — the app will say alerts were NOT sent (see .env.example)',
  );

  console.log(
    codes.exposeCode
      ? '  AUTH: development login codes are echoed in API responses (set NODE_ENV=production to disable)'
      : `  AUTH: sign-in codes via ${codes.sender.channel}`,
  );
  if (pepper.generated) {
    console.warn('  AUTH: AUTH_PEPPER is unset, so sign-in codes stop working after a restart. Set it in .env.');
  }

  if (segmentCount === 0) {
    console.log('  no segments yet — run: npm run ingest -- --city=nashik');
    return;
  }

  // Build the routing graph once, in the background, so the first route request
  // does not pay ~5 s for it on a 42k-segment city.
  setImmediate(() => {
    const startedAt = Date.now();
    try {
      const network = networkStore.get(city);
      const components = new Set(network.graph.componentOf.values()).size;
      const largest = Math.max(0, ...network.graph.componentSize.values());
      console.log(
        `  routing graph: ${network.graph.nodes.size} nodes, ${network.segments.length} segments, ` +
          `${components} components (largest ${Math.round((100 * largest) / Math.max(1, network.graph.nodes.size))}%) ` +
          `in ${Date.now() - startedAt} ms`,
      );
    } catch (error) {
      console.error('  routing graph warmup failed:', error);
    }
  });
});

function shutdown(signal: string): void {
  console.log(`\n${signal} received, closing server`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

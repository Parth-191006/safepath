/**
 * Sends one real SMS through the configured Twilio account.
 *
 *   npm run twilio:test -- --to=+919876543210
 *
 * Prints only the outcome and the provider message id — never the credentials and
 * never the recipient's number. Exits non-zero on failure so it can gate a deploy.
 */
import { loadDotEnv } from '../apps/api/src/env';
import { createNotifierFromEnv } from '../apps/api/src/sos/notifier';

async function main(): Promise<void> {
  loadDotEnv();

  const recipient = process.argv.find((argument) => argument.startsWith('--to='))?.slice('--to='.length) ?? '';
  if (!/^\+?\d{8,15}$/.test(recipient)) {
    console.error('Usage: npm run twilio:test -- --to=+919876543210');
    process.exit(2);
  }

  const notifier = createNotifierFromEnv();
  if (!notifier.configured()) {
    console.error(
      'SMS is not configured. Set SMS_ENABLED=true plus TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER.',
    );
    process.exit(2);
  }

  const result = await notifier.send({
    to: recipient,
    body: 'SafePath test message. SMS delivery for SOS alerts is working. This is a pilot, not an emergency service.',
  });

  if (!result.ok) {
    console.error(`FAILED: ${result.detail}`);
    process.exit(1);
  }

  console.log(`OK: ${result.detail}${result.messageSid ? ` (message ${result.messageSid})` : ''}`);
}

void main();

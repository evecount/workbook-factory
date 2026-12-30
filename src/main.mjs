// Entry point: node src/main.mjs
// Health, skins, guides, preview and static files work with no Stripe env at
// all. Checkout needs STRIPE_SECRET_KEY; price IDs and the public base URL
// have defaults. Turso wins when set, then Postgres (DATABASE_URL), then a
// local SQLite file.

import { createServer } from 'node:http';
import { configFromEnv, missingStripeEnv } from './server.mjs';
import { handleRequest } from './runtime.mjs';

const config = configFromEnv();
const missing = missingStripeEnv(config);
if (missing.length) {
  console.warn(`Stripe not configured yet (missing: ${missing.join(', ')}). Checkout will return 503.`);
}
if (!config.resendApiKey || !config.emailFrom) {
  console.warn('RESEND_API_KEY or EMAIL_FROM is not set: download emails will be skipped.');
}

const server = createServer(handleRequest);
server.listen(config.port, () => console.log(`Workbook factory listening on port ${config.port}`));

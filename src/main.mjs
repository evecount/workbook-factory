// Entry point: node src/main.mjs
// Health, skins, guides, preview and static files work with no Stripe env at
// all. Checkout needs STRIPE_SECRET_KEY; price IDs and the public base URL
// have defaults. Turso wins when set, then Postgres (DATABASE_URL), then a
// local SQLite file.

import { createServer } from 'node:http';
import * as skins from './skins.mjs';
import * as workbook from './workbook.mjs';
import * as guideCatalog from './guides/index.mjs';
import { generateGuidePdf, validateGuideAnswers } from './guidePdf.mjs';
import { configFromEnv, createApp, missingStripeEnv } from './server.mjs';
import { createStoreFromEnv, ensureDownloadSecret } from './store.mjs';

const config = configFromEnv();
const store = await createStoreFromEnv(process.env);
config.downloadLinkSecret = await ensureDownloadSecret(store, process.env);

if (process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN) {
  console.log('Using Turso HTTP store for orders and webhook events.');
} else if (process.env.DATABASE_URL) {
  console.log('Using Postgres store for orders and webhook events.');
} else {
  console.log('Using local SQLite store for orders and webhook events.');
}
const missing = missingStripeEnv(config);
if (missing.length) {
  console.warn(`Stripe not configured yet (missing: ${missing.join(', ')}). Checkout will return 503.`);
}
if (!config.resendApiKey || !config.emailFrom) {
  console.warn('RESEND_API_KEY or EMAIL_FROM is not set: download emails will be skipped.');
}

const guides = {
  listGuides: guideCatalog.listGuides,
  validateGuideAnswers,
  generateGuidePdf,
};

const server = createServer(createApp({ store, workbook, skins, guides, config }));
server.listen(config.port, () => console.log(`Workbook factory listening on port ${config.port}`));

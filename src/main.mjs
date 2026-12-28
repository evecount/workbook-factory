// Entry point: node src/main.mjs
// Health, skins, guides, preview and static files work with no Stripe env at
// all; checkout fails clearly (503, naming the missing vars) until Stripe is
// configured. Turso is used when TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are
// set; otherwise DATA_FILE or in-memory.

import { createServer } from 'node:http';
import * as skins from './skins.mjs';
import * as workbook from './workbook.mjs';
import * as guideCatalog from './guides/index.mjs';
import { generateGuidePdf, validateGuideAnswers } from './guidePdf.mjs';
import { configFromEnv, createApp, missingStripeEnv } from './server.mjs';
import { createStoreFromEnv } from './store.mjs';

const config = configFromEnv();
const store = await createStoreFromEnv(process.env);
if (config.tursoDatabaseUrl && config.tursoAuthToken) {
  console.log('Using Turso HTTP store for orders and webhook events.');
} else if (!config.dataFile) {
  console.warn('DATA_FILE is not set: orders live in memory and vanish on restart.');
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

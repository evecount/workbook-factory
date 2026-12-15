// Entry point: node src/main.mjs
// Health, skins, preview and static files work with no Stripe env at all;
// checkout fails clearly (503, naming the missing vars) until Stripe is
// configured. Single instance only (see store.mjs).

import { createServer } from 'node:http';
import * as skins from './skins.mjs';
import * as workbook from './workbook.mjs';
import { configFromEnv, createApp, missingStripeEnv } from './server.mjs';
import { createFileStore, createMemoryStore } from './store.mjs';

const config = configFromEnv();
const store = config.dataFile ? createFileStore(config.dataFile) : createMemoryStore();
if (!config.dataFile) {
  console.warn('DATA_FILE is not set: orders live in memory and vanish on restart.');
}
const missing = missingStripeEnv(config);
if (missing.length) {
  console.warn(`Stripe not configured yet (missing: ${missing.join(', ')}). Checkout will return 503.`);
}

const server = createServer(createApp({ store, workbook, skins, config }));
server.listen(config.port, () => console.log(`Workbook factory listening on port ${config.port}`));

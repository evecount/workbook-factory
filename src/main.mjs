// Entry point: node src/main.mjs
// Also exports the request handler for hosts that invoke the start file
// as a function. Health, preview and the shop page work with no secrets.

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { configFromEnv, missingStripeEnv } from './server.mjs';
import { handleRequest } from './runtime.mjs';

export default handleRequest;

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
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
}

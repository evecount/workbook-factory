// Shared runtime for local listen() and the published serverless function.
// Store setup is lazy so GET / can still render if the database is briefly
// unavailable, and so missing secrets never crash the shop page.

import * as skins from './skins.mjs';
import * as workbook from './workbook.mjs';
import * as guideCatalog from './guides/index.mjs';
import { generateGuidePdf, validateGuideAnswers } from './guidePdf.mjs';
import { configFromEnv, createApp } from './server.mjs';
import { createMemoryStore, createStoreFromEnv, ensureDownloadSecret } from './store.mjs';

const guides = {
  listGuides: guideCatalog.listGuides,
  validateGuideAnswers,
  generateGuidePdf,
};

let ready = null;

async function boot() {
  const config = configFromEnv();
  let store;
  try {
    store = await createStoreFromEnv(process.env);
    config.downloadLinkSecret = await ensureDownloadSecret(store, process.env);
  } catch (err) {
    console.error('Store setup failed; serving the shop from a temporary memory store.');
    console.error(err?.message || err);
    store = createMemoryStore();
    config.downloadLinkSecret = await ensureDownloadSecret(store, process.env);
  }
  return createApp({ store, workbook, skins, guides, config });
}

export function getHandler() {
  ready ??= boot().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

export async function handleRequest(req, res) {
  try {
    const handler = await getHandler();
    return handler(req, res);
  } catch {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    res.end('The shop could not start.');
  }
}

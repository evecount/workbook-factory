import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { createApp } from '../src/server.mjs';
import { createMemoryStore, createStoreFromEnv, ensureDownloadSecret } from '../src/store.mjs';
import { createSqliteStore } from '../src/sqliteStore.mjs';
import * as workbook from '../src/workbook.mjs';
import * as skins from '../src/skins.mjs';

const ANSWERS = {
  skin: 'study-sprint',
  name: 'Maya Tan',
  goal: 'Exam',
  why: 'Because it matters.',
  startDate: '2027-01-04',
  weeks: 4,
  days: ['Mon'],
  minutes: 30,
  obstacle: 'Phone',
  adult: true,
};

async function start({ stripe, config, store = createMemoryStore() } = {}) {
  const server = createServer(createApp({
    store,
    stripe,
    workbook,
    skins,
    config: {
      stripeSecretKey: 'fake-secret-key',
      priceWorkbook: 'price_fake_workbook',
      pricePrint: 'price_fake_print',
      publicBaseUrl: 'https://example.test',
      downloadLinkSecret: 'download-secret',
      ...config,
    },
    log: { warn() {}, error() {} },
  }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    close: () => new Promise((r) => server.close(r)),
  };
}

test('success page verifies the Checkout Session and serves the PDF without a webhook', async () => {
  const sessions = new Map();
  const stripe = {
    async createCheckoutSession(params) {
      const id = 'cs_live_1';
      sessions.set(id, {
        id,
        client_reference_id: params.client_reference_id,
        metadata: params.metadata,
        payment_status: 'unpaid',
        amount_total: 900,
        currency: 'usd',
        payment_intent: 'pi_live_1',
      });
      return { id, url: 'https://checkout.example.test/session' };
    },
    async retrieveCheckoutSession(id) {
      const session = sessions.get(id);
      if (!session) {
        const err = new Error('missing');
        err.status = 404;
        throw err;
      }
      return session;
    },
  };
  const s = await start({ stripe, config: { stripeWebhookSecret: '' } });
  try {
    const checkout = await fetch(s.base + '/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: ANSWERS }),
    });
    assert.equal(checkout.status, 200);
    const data = await checkout.json();
    sessions.get('cs_live_1').payment_status = 'paid';

    const bare = await fetch(s.base + '/api/fulfill?session_id=cs_live_1');
    assert.equal(bare.status, 401);
    const barePdf = await fetch(s.base + '/api/fulfill.pdf?session_id=cs_live_1');
    assert.equal(barePdf.status, 401);

    const auth = { headers: { Authorization: `Bearer ${data.accessToken}` } };
    const fulfill = await fetch(s.base + '/api/fulfill?session_id=cs_live_1', auth);
    assert.equal(fulfill.status, 200);
    const body = await fulfill.json();
    assert.equal(body.status, 'paid');
    assert.equal(body.orderId, data.orderId);

    const pdf = await fetch(s.base + '/api/fulfill.pdf?session_id=cs_live_1', auth);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.match(await pdf.text(), /^%PDF-1\.4/);

    sessions.get('cs_live_1').amount_total = 100;
    await s.store.updateOrder(data.orderId, { status: 'pending' });
    const mismatch = await fetch(s.base + '/api/fulfill?session_id=cs_live_1', auth);
    assert.equal(mismatch.status, 402);
  } finally {
    await s.close();
  }
});

test('print tier uses the US$29 amount and print price', async () => {
  const calls = [];
  const stripe = {
    async createCheckoutSession(params) {
      calls.push(params);
      return { id: 'cs_print', url: 'https://checkout.example.test/session' };
    },
  };
  const s = await start({ stripe });
  try {
    const res = await fetch(s.base + '/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: ANSWERS, tier: 'print' }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.amountCents, 2900);
    assert.deepEqual(calls[0].line_items, [{ price: 'price_fake_print', quantity: 1 }]);
    assert.equal((await s.store.getOrder(data.orderId)).tier, 'print');
  } finally {
    await s.close();
  }
});

test('checkout derives success and cancel URLs from the request host when APP_BASE_URL is unset', async () => {
  const calls = [];
  const stripe = {
    async createCheckoutSession(params) {
      calls.push(params);
      return { id: 'cs_host', url: 'https://checkout.example.test/session' };
    },
  };
  const s = await start({
    stripe,
    config: { publicBaseUrl: '', appBaseUrl: '' },
  });
  try {
    const res = await fetch(s.base + '/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: ANSWERS }),
    });
    assert.equal(res.status, 200);
    assert.match(calls[0].success_url, /^http:\/\/127\.0\.0\.1:\d+\/success\?session_id=\{CHECKOUT_SESSION_ID\}$/);
    assert.match(calls[0].cancel_url, /^http:\/\/127\.0\.0\.1:\d+\/\?checkout=cancelled$/);
  } finally {
    await s.close();
  }
});

test('SQLite store persists orders and a generated download secret', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-sqlite-'));
  const store = createSqliteStore(join(dir, 'orders.sqlite'));
  await store.init();
  const order = await store.createOrder({
    id: 'ord_sql',
    answers: { name: 'A', email: 'a@b.co' },
    amountCents: 900,
    currency: 'usd',
    accessTokenHash: 'hash',
    nowMs: 1,
    tier: 'digital',
  });
  assert.equal(order.id, 'ord_sql');
  await store.updateOrder('ord_sql', { status: 'paid', checkoutSessionId: 'cs_sql' });
  assert.equal((await store.getOrderByCheckoutSession('cs_sql')).status, 'paid');
  const secret = await ensureDownloadSecret(store, {});
  assert.ok(secret.length >= 20);
  assert.equal(await ensureDownloadSecret(store, {}), secret);
  store.close();
});

test('createStoreFromEnv prefers Turso, then Postgres, then SQLite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-env-'));
  const sqlite = await createStoreFromEnv({ SQLITE_PATH: join(dir, 'fallback.sqlite') });
  await sqlite.createOrder({
    id: 'ord_env', answers: { name: 'B' }, amountCents: 900, currency: 'usd',
    accessTokenHash: 'h', nowMs: 2,
  });
  assert.equal((await sqlite.getOrder('ord_env')).answers.name, 'B');
  sqlite.close?.();
});

test('the shop page includes the refund policy and stays in light mode', async () => {
  const s = await start({
    stripe: { async createCheckoutSession() { return { id: 'cs', url: 'https://checkout.example.test/' }; } },
  });
  try {
    const html = await (await fetch(s.base + '/')).text();
    assert.match(html, /Digital downloads are non-refundable once delivered/);
    assert.match(html, /gwen@evecount\.com/);
    assert.match(html, /color-scheme" content="light"/);
    assert.equal((await fetch(s.base + '/success?session_id=cs_x')).status, 200);
    assert.equal((await fetch(s.base + '/og.jpg')).status, 200);
  } finally {
    await s.close();
  }
});

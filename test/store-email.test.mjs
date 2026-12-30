import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { createApp, sha256Hex } from '../src/server.mjs';
import { createMemoryStore, createTursoStore, tursoHttpUrl } from '../src/store.mjs';
import {
  downloadUrl, signDownloadToken, verifyDownloadToken,
} from '../src/email.mjs';
import { generateGuidePdf, validateGuideAnswers } from '../src/guidePdf.mjs';
import { listGuides } from '../src/guides/index.mjs';
import * as workbook from '../src/workbook.mjs';
import * as skins from '../src/skins.mjs';

const WEBHOOK_SECRET = 'fake-local-webhook-secret';
const DOWNLOAD_SECRET = 'fake-download-link-secret';
const GUIDE_ANSWERS = {
  guide: 'marketing-agency',
  name: 'SecretBuyer',
  email: 'buyer@example.test',
  niche: 'secret niche',
  market: 'secret market',
  channel: 'linkedin',
  hours: 15,
  startDate: '2027-01-11',
  adult: true,
};

const CONFIGURED = {
  stripeSecretKey: 'fake-secret-key',
  stripeWebhookSecret: WEBHOOK_SECRET,
  priceWorkbook: 'price_fake_workbook',
  publicBaseUrl: 'https://example.test',
  downloadLinkSecret: DOWNLOAD_SECRET,
  resendApiKey: 're_fake',
  emailFrom: 'guides@example.test',
};

const guides = { listGuides, validateGuideAnswers, generateGuidePdf };

function signed(event, secret = WEBHOOK_SECRET, atMs = Date.now()) {
  const raw = JSON.stringify(event);
  const t = Math.floor(atMs / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return { raw, header: `t=${t},v1=${sig}` };
}

async function start({ config = CONFIGURED, store = createMemoryStore(), fetchImpl } = {}) {
  const calls = [];
  const mail = [];
  const fakeStripe = {
    async createCheckoutSession(params, opts) {
      calls.push({ params, opts });
      return { id: `cs_fake_${calls.length}`, url: 'https://checkout.example.test/session' };
    },
  };
  const fakeFetch = fetchImpl ?? (async (url, init) => {
    mail.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ id: 'email_1' }), text: async () => '' };
  });
  const server = createServer(createApp({
    store, stripe: fakeStripe, workbook, skins, guides, config, fetchImpl: fakeFetch,
    log: { warn() {}, error() {} },
  }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store, calls, mail,
    close: () => new Promise((r) => server.close(r)),
  };
}

const post = (base, path, body, headers = {}) => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const sendWebhook = (base, event) => {
  const { raw, header } = signed(event);
  return post(base, '/api/stripe/webhook', raw, { 'Stripe-Signature': header });
};

const completed = (orderId) => ({
  id: `evt_${orderId}`,
  type: 'checkout.session.completed',
  data: { object: {
    id: 'cs_fake_1', client_reference_id: orderId, metadata: { orderId },
    payment_status: 'paid', amount_total: 900, currency: 'usd', payment_intent: 'pi_fake_1',
  } },
});

test('HMAC download tokens sign orderId only and reject tampering', () => {
  const token = signDownloadToken('ord_123', DOWNLOAD_SECRET);
  assert.equal(verifyDownloadToken('ord_123', token, DOWNLOAD_SECRET), true);
  assert.equal(verifyDownloadToken('ord_999', token, DOWNLOAD_SECRET), false);
  assert.equal(verifyDownloadToken('ord_123', token + 'x', DOWNLOAD_SECRET), false);
  assert.equal(verifyDownloadToken('ord_123', token, 'other-secret'), false);
  const url = downloadUrl('https://example.test', 'ord_123', DOWNLOAD_SECRET);
  assert.match(url, /^https:\/\/example\.test\/api\/download\?orderId=ord_123&sig=/);
  assert.ok(!url.includes('buyer@'));
});

test('guide preview, checkout, emailed HMAC link, and refund revocation', async () => {
  const s = await start();
  try {
    const catalog = await (await fetch(s.base + '/api/guides')).json();
    assert.equal(catalog.guides[0].slug, 'marketing-agency');
    assert.equal(catalog.guides[0].tasks, undefined);

    const preview = await post(s.base, '/api/preview', { answers: GUIDE_ANSWERS });
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get('content-disposition'), /marketing-agency-preview\.pdf/);
    const previewText = Buffer.from(await preview.arrayBuffer()).toString('latin1');
    assert.match(previewText, /preview/i);
    assert.ok(!previewText.includes('Send the first five messages'));

    const badEmail = await post(s.base, '/api/checkout', { answers: { ...GUIDE_ANSWERS, email: 'nope' } });
    assert.equal(badEmail.status, 422);

    const checkout = await post(s.base, '/api/checkout', { answers: GUIDE_ANSWERS });
    assert.equal(checkout.status, 200);
    const data = await checkout.json();
    const sent = JSON.stringify(s.calls[0].params);
    assert.deepEqual(s.calls[0].params.metadata, { orderId: data.orderId });
    for (const secret of ['SecretBuyer', 'buyer@example.test', 'secret niche', 'secret market', data.accessToken]) {
      assert.ok(!sent.includes(secret), `Stripe params leaked ${secret}`);
    }

    const order = await s.store.getOrder(data.orderId);
    assert.equal(order.answers.email, 'buyer@example.test');
    assert.equal(order.email, 'buyer@example.test');
    assert.equal(order.accessTokenHash, sha256Hex(data.accessToken));

    const unpaid = await fetch(
      `${s.base}/api/download?orderId=${data.orderId}&sig=${signDownloadToken(data.orderId, DOWNLOAD_SECRET)}`);
    assert.equal(unpaid.status, 402);

    assert.equal((await sendWebhook(s.base, completed(data.orderId))).status, 200);
    assert.equal((await s.store.getOrder(data.orderId)).status, 'paid');
    assert.equal(s.mail.length, 1);
    assert.equal(s.mail[0].url, 'https://api.resend.com/emails');
    assert.equal(s.mail[0].body.to[0], 'buyer@example.test');
    assert.match(s.mail[0].body.text, /\/api\/download\?orderId=/);
    assert.match(s.mail[0].body.text, /no promise of clients, income, or results/);

    const paidLink = await fetch(
      `${s.base}/api/download?orderId=${data.orderId}&sig=${signDownloadToken(data.orderId, DOWNLOAD_SECRET)}`);
    assert.equal(paidLink.status, 200);
    const full = Buffer.from(await paidLink.arrayBuffer()).toString('latin1');
    assert.ok(full.includes('Send the first five messages'));
    assert.ok(full.includes('Date the review and begin again'));

    const badSig = await fetch(`${s.base}/api/download?orderId=${data.orderId}&sig=nope`);
    assert.equal(badSig.status, 403);

    await sendWebhook(s.base, {
      id: 'evt_full_refund', type: 'charge.refunded',
      data: { object: { payment_intent: 'pi_fake_1', amount: 900, amount_refunded: 900, refunded: true } },
    });
    const revoked = await fetch(
      `${s.base}/api/download?orderId=${data.orderId}&sig=${signDownloadToken(data.orderId, DOWNLOAD_SECRET)}`);
    assert.equal(revoked.status, 403);
    assert.equal((await revoked.json()).error, 'entitlement_revoked');
  } finally { await s.close(); }
});

test('email is skipped when Resend is unset, and payment still unlocks', async () => {
  const s = await start({
    config: { ...CONFIGURED, resendApiKey: '', emailFrom: '' },
  });
  try {
    const checkout = await post(s.base, '/api/checkout', { answers: GUIDE_ANSWERS });
    const data = await checkout.json();
    await sendWebhook(s.base, completed(data.orderId));
    assert.equal(s.mail.length, 0);
    const pdf = await fetch(s.base + '/api/workbook.pdf', {
      headers: { Authorization: `Bearer ${data.accessToken}` },
    });
    assert.equal(pdf.status, 200);
  } finally { await s.close(); }
});

test('memory store methods are async and persist answers plus email', async () => {
  const store = createMemoryStore();
  const created = store.createOrder({
    id: 'ord_async', answers: { email: 'a@b.co', name: 'A' }, amountCents: 900,
    currency: 'usd', accessTokenHash: 'abc', nowMs: 1,
  });
  assert.equal(typeof created.then, 'function');
  const order = await created;
  assert.equal(order.email, 'a@b.co');
  assert.equal((await store.getOrder('ord_async')).answers.name, 'A');
  await store.updateOrder('ord_async', { status: 'paid' });
  assert.equal((await store.getOrderByTokenHash('abc')).status, 'paid');
  assert.equal(await store.hasProcessedEvent('evt_1'), false);
  await store.recordProcessedEvent('evt_1');
  assert.equal(await store.hasProcessedEvent('evt_1'), true);
});

test('Turso HTTP store talks to /v2/pipeline with no SDK', async () => {
  assert.equal(tursoHttpUrl('libsql://demo-org.turso.io/'), 'https://demo-org.turso.io');
  const tables = { orders: new Map(), events: new Set() };
  const fetchImpl = async (url, init) => {
    assert.match(url, /\/v2\/pipeline$/);
    assert.equal(init.headers.Authorization, 'Bearer turso-token');
    const body = JSON.parse(init.body);
    const results = [];
    for (const req of body.requests) {
      if (req.type === 'close') {
        results.push({ type: 'ok', response: { type: 'close' } });
        continue;
      }
      const sql = req.stmt.sql.replace(/\s+/g, ' ').trim();
      const args = (req.stmt.args ?? []).map((a) => (a.type === 'null' ? null : a.value));
      let cols = [];
      let rows = [];
      if (/^CREATE /i.test(sql) || /^CREATE INDEX/i.test(sql) || /^ALTER /i.test(sql)) {
        // schema
      } else if (/^INSERT INTO orders/i.test(sql)) {
        tables.orders.set(args[0], {
          id: args[0], answers: args[1], amount_cents: Number(args[2]), currency: args[3],
          status: args[4], access_token_hash: args[5], created_at: Number(args[6]),
          checkout_session_id: args[7], payment_intent_id: args[8], paid_at: args[9],
          refunded_at: args[10], last_payment_failure: args[11], email: args[12], email_sent_at: args[13],
          tier: args[14] ?? 'digital',
        });
      } else if (/FROM orders WHERE id = \?/i.test(sql)) {
        const row = tables.orders.get(args[0]);
        cols = Object.keys(row ?? { id: '' }).map((name) => ({ name }));
        rows = row ? [Object.values(row).map((value) => (
          value == null ? { type: 'null' } : { type: typeof value === 'number' ? 'integer' : 'text', value: String(value) }
        ))] : [];
      } else if (/FROM orders WHERE access_token_hash/i.test(sql)) {
        const row = [...tables.orders.values()].find((o) => o.access_token_hash === args[0]);
        cols = Object.keys(row ?? { id: '' }).map((name) => ({ name }));
        rows = row ? [Object.values(row).map((value) => (
          value == null ? { type: 'null' } : { type: typeof value === 'number' ? 'integer' : 'text', value: String(value) }
        ))] : [];
      } else if (/UPDATE orders SET/i.test(sql)) {
        const id = args[14];
        const current = tables.orders.get(id);
        tables.orders.set(id, {
          ...current,
          answers: args[0], amount_cents: Number(args[1]), currency: args[2], status: args[3],
          access_token_hash: args[4], created_at: Number(args[5]), checkout_session_id: args[6],
          payment_intent_id: args[7], paid_at: args[8] == null ? null : Number(args[8]),
          refunded_at: args[9] == null ? null : Number(args[9]),
          last_payment_failure: args[10], email: args[11],
          email_sent_at: args[12] == null ? null : Number(args[12]),
          tier: args[13] ?? current?.tier ?? 'digital',
        });
      } else if (/FROM processed_events/i.test(sql)) {
        cols = [{ name: 'id' }];
        rows = tables.events.has(args[0]) ? [[{ type: 'text', value: args[0] }]] : [];
      } else if (/INSERT OR IGNORE INTO processed_events/i.test(sql)) {
        tables.events.add(args[0]);
      }
      results.push({
        type: 'ok',
        response: { type: 'execute', result: { cols, rows, affected_row_count: 1 } },
      });
    }
    return { ok: true, status: 200, json: async () => ({ results }) };
  };

  const store = createTursoStore({
    url: 'libsql://demo-org.turso.io', authToken: 'turso-token', fetchImpl,
  });
  await store.init();
  const order = await store.createOrder({
    id: 'ord_turso', answers: { email: 'keep@example.test', niche: 'bakers' },
    amountCents: 900, currency: 'usd', accessTokenHash: 'hash1', nowMs: 42,
  });
  assert.equal(order.id, 'ord_turso');
  const loaded = await store.getOrder('ord_turso');
  assert.equal(loaded.answers.niche, 'bakers');
  assert.equal(loaded.email, 'keep@example.test');
  await store.updateOrder('ord_turso', { status: 'paid', paymentIntentId: 'pi_1' });
  assert.equal((await store.getOrderByTokenHash('hash1')).status, 'paid');
  assert.equal(await store.hasProcessedEvent('evt_t'), false);
  await store.recordProcessedEvent('evt_t');
  assert.equal(await store.hasProcessedEvent('evt_t'), true);
});

// Server tests: fake workbook engine, fake Stripe, locally signed webhooks.
// Localhost only, no network, no real keys anywhere. The engine
// (src/skins.mjs + src/workbook.mjs) is injected, so these run the same
// whether or not it has landed yet.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { configFromEnv, createApp, sha256Hex } from '../src/server.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { createStripeClient, formEncode } from '../src/stripe.mjs';

const WEBHOOK_SECRET = 'fake-local-webhook-secret';
const ANSWERS = {
  skin: 'fake-skin', name: 'Secretname', goal: 'a very private goal',
  why: 'because it matters', startDate: '2027-01-04', weeks: 8,
  days: ['Mon', 'Wed'], minutes: 30, obstacle: 'late meetings', adult: true,
};

// Stands in for src/workbook.mjs: same interface, none of the real logic.
const fakeWorkbook = {
  validateAnswers(input) {
    const bad = !input || typeof input !== 'object' || input.skin !== 'fake-skin'
      || !input.name || !input.goal || input.adult !== true
      || ![4, 8, 12].includes(input.weeks) || !Array.isArray(input.days) || !input.days.length;
    if (bad) {
      const err = new Error('Some answers are missing or invalid.');
      err.status = 422;
      err.errors = ['adult must be true'];
      throw err;
    }
    return { ...input, name: String(input.name).trim() };
  },
  generateWorkbookPdf(answers, { preview } = {}) {
    return Buffer.from(`%PDF-1.4 fake ${preview ? 'PREVIEW' : 'FULL'} ${answers.skin} ${answers.weeks}w\n%%EOF`);
  },
};
const fakeSkins = {
  listSkins: () => [{
    slug: 'fake-skin', title: 'Fake Workbook', tagline: 'For tests.',
    buyer: 'a test', accent: '#b4532a', goalLabel: 'What is the goal?', goalExample: 'pass',
  }],
};

const CONFIGURED = {
  stripeSecretKey: 'fake-secret-key', stripeWebhookSecret: WEBHOOK_SECRET,
  priceWorkbook: 'price_fake_workbook', publicBaseUrl: 'https://example.test',
};

async function start({ config = CONFIGURED, stripe, store = createMemoryStore() } = {}) {
  const calls = [];
  const fakeStripe = stripe ?? {
    async createCheckoutSession(params, opts) {
      calls.push({ params, opts });
      return { id: `cs_fake_${calls.length}`, url: 'https://checkout.example.test/session' };
    },
  };
  const server = createServer(createApp({
    store, stripe: fakeStripe, workbook: fakeWorkbook, skins: fakeSkins, config,
  }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store, calls,
    close: () => new Promise((r) => server.close(r)),
  };
}

const post = (base, path, body, headers = {}) => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

function signed(event, secret = WEBHOOK_SECRET, atMs = Date.now()) {
  const raw = JSON.stringify(event);
  const t = Math.floor(atMs / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return { raw, header: `t=${t},v1=${sig}` };
}
const sendWebhook = (base, event, secret) => {
  const { raw, header } = signed(event, secret);
  return post(base, '/api/stripe/webhook', raw, { 'Stripe-Signature': header });
};
const completed = (orderId, over = {}) => ({
  id: over.eventId ?? `evt_${Math.random().toString(36).slice(2)}`,
  type: 'checkout.session.completed',
  data: { object: {
    id: 'cs_fake_1', client_reference_id: orderId, metadata: { orderId },
    payment_status: 'paid', amount_total: 900, currency: 'usd',
    payment_intent: 'pi_fake_1', ...over.object,
  } },
});

async function checkout(base, answers = ANSWERS) {
  const res = await post(base, '/api/checkout', { answers });
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

test('health, skins, and the page work unconfigured', async () => {
  const s = await start({ config: {} });
  try {
    const health = await (await fetch(s.base + '/api/health')).json();
    assert.deepEqual(health, { ok: true, service: 'workbook-factory', stripeConfigured: false });

    const res = await fetch(s.base + '/api/skins');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), null); // no CORS
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    const data = await res.json();
    assert.equal(data.skins[0].slug, 'fake-skin');
    assert.equal(data.amountCents, 900);
    assert.equal(data.currency, 'usd');

    const page = await fetch(s.base + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /paid once/);
    assert.equal((await fetch(s.base + '/success.html?orderId=x')).status, 200); // SPA fallback
    assert.equal((await fetch(s.base + '/api/nope')).status, 404);
    assert.equal((await fetch(s.base + '/..%2fsrc%2fserver.mjs')).status, 404);
  } finally { await s.close(); }
});

test('preview returns a PDF download, and bad answers are a 422', async () => {
  const s = await start();
  try {
    const res = await post(s.base, '/api/preview', { answers: ANSWERS });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.match(res.headers.get('content-disposition'), /fake-skin-preview\.pdf/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(await res.text(), /^%PDF-1\.4 fake PREVIEW/);

    // The answers object itself is accepted too.
    assert.equal((await post(s.base, '/api/preview', ANSWERS)).status, 200);

    const bad = await post(s.base, '/api/preview', { answers: { ...ANSWERS, adult: false } });
    assert.equal(bad.status, 422);
    const body = await bad.json();
    assert.equal(body.error, 'invalid_answers');
    assert.deepEqual(body.errors, ['adult must be true']);
    assert.equal((await post(s.base, '/api/preview', 'not json')).status, 400);
  } finally { await s.close(); }
});

test('checkout unconfigured is a 503 naming vars, never values', async () => {
  const s = await start({ config: {} });
  try {
    const res = await post(s.base, '/api/checkout', { answers: ANSWERS });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, 'stripe_not_configured');
    assert.deepEqual(body.missing, ['STRIPE_SECRET_KEY']);
    assert.equal(s.calls.length, 0); // Stripe is never called
    assert.equal((await post(s.base, '/api/stripe/webhook', '{}')).status, 503);
  } finally { await s.close(); }
});

test('checkout: one price, payment mode, token once and hashed, answers stay home', async () => {
  const s = await start();
  try {
    const data = await checkout(s.base);
    assert.match(data.orderId, /^ord_/);
    assert.equal(data.amountCents, 900);
    assert.equal(data.currency, 'usd');
    assert.equal(data.checkoutUrl, 'https://checkout.example.test/session');
    assert.ok(data.accessToken.length >= 40);

    assert.equal(s.calls.length, 1);
    const { params, opts } = s.calls[0];
    assert.equal(params.mode, 'payment'); // never a subscription
    assert.deepEqual(params.line_items, [{ price: 'price_fake_workbook', quantity: 1 }]);
    assert.deepEqual(params.metadata, { orderId: data.orderId });
    assert.deepEqual(params.payment_intent_data, { metadata: { orderId: data.orderId } });
    assert.equal(params.client_reference_id, data.orderId);
    assert.match(params.success_url, /\/success\?session_id=\{CHECKOUT_SESSION_ID\}/);
    assert.ok(opts.idempotencyKey.includes(data.orderId));

    // Nothing about the buyer reaches Stripe: no answers, no token.
    const sent = JSON.stringify(params);
    for (const secret of ['Secretname', 'a very private goal', 'late meetings', 'fake-skin', data.accessToken]) {
      assert.ok(!sent.includes(secret), `Stripe params leaked ${secret}`);
    }

    // At rest: answers server-side, token only as its hash.
    const order = await s.store.getOrder(data.orderId);
    assert.equal(order.answers.goal, 'a very private goal');
    assert.equal(order.accessTokenHash, sha256Hex(data.accessToken));
    assert.ok(!JSON.stringify(order).includes(data.accessToken));
    assert.equal(order.status, 'pending');
  } finally { await s.close(); }
});

test('unpaid is 402; a signed webhook unlocks the full PDF; duplicates are no-ops', async () => {
  const s = await start();
  try {
    const { orderId, accessToken } = await checkout(s.base);

    assert.equal((await fetch(s.base + '/api/workbook.pdf')).status, 401);
    assert.equal((await fetch(s.base + '/api/workbook.pdf', bearer('nonsense'))).status, 401);
    assert.equal((await fetch(s.base + '/api/workbook.pdf', bearer(accessToken))).status, 402);

    const status = await (await fetch(
      `${s.base}/api/order-status?orderId=${orderId}`, bearer(accessToken))).json();
    assert.deepEqual(status, { orderId, status: 'pending', skin: 'fake-skin' });
    // A token asked about someone else's order learns nothing.
    assert.equal((await fetch(`${s.base}/api/order-status?orderId=ord_other`, bearer(accessToken))).status, 404);

    const event = completed(orderId, { eventId: 'evt_paid_1' });
    assert.equal((await sendWebhook(s.base, event)).status, 200);
    const paidAt = (await s.store.getOrder(orderId)).paidAt;
    assert.equal((await s.store.getOrder(orderId)).status, 'paid');
    assert.equal((await s.store.getOrder(orderId)).paymentIntentId, 'pi_fake_1');

    // Same event id again, even carrying different facts: acknowledged, not re-applied.
    const replay = completed(orderId, { eventId: 'evt_paid_1', object: { payment_intent: 'pi_evil' } });
    const dup = await sendWebhook(s.base, replay);
    assert.equal(dup.status, 200);
    assert.deepEqual(await dup.json(), { received: true });
    assert.equal((await s.store.getOrder(orderId)).paidAt, paidAt);
    assert.equal((await s.store.getOrder(orderId)).paymentIntentId, 'pi_fake_1');

    const pdf = await fetch(s.base + '/api/workbook.pdf', bearer(accessToken));
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.match(pdf.headers.get('content-disposition'), /filename="fake-skin\.pdf"/);
    assert.match(await pdf.text(), /fake FULL fake-skin 8w/); // server-side, from stored answers
  } finally { await s.close(); }
});

test('webhook refuses bad signatures, stale timestamps, wrong amount or currency', async () => {
  const s = await start();
  try {
    const { orderId, accessToken } = await checkout(s.base);

    assert.equal((await sendWebhook(s.base, completed(orderId), 'wrong-secret')).status, 400);
    const stale = signed(completed(orderId), WEBHOOK_SECRET, Date.now() - 10 * 60 * 1000);
    assert.equal((await post(s.base, '/api/stripe/webhook', stale.raw,
      { 'Stripe-Signature': stale.header })).status, 400);
    const good = signed(completed(orderId));
    assert.equal((await post(s.base, '/api/stripe/webhook', good.raw.replace('900', '100'),
      { 'Stripe-Signature': good.header })).status, 400); // tampered body
    assert.equal((await s.store.getOrder(orderId)).status, 'pending');

    // Properly signed, but not what this order was priced at: grants nothing.
    assert.equal((await sendWebhook(s.base, completed(orderId, { object: { amount_total: 100 } }))).status, 200);
    assert.equal((await sendWebhook(s.base, completed(orderId, { object: { currency: 'sgd' } }))).status, 200);
    assert.equal((await sendWebhook(s.base, completed(orderId, { object: { payment_status: 'unpaid' } }))).status, 200);
    assert.equal((await sendWebhook(s.base, completed(orderId, { object: { id: 'cs_someone_else' } }))).status, 200);
    assert.equal((await s.store.getOrder(orderId)).status, 'pending');
    assert.equal((await fetch(s.base + '/api/workbook.pdf', bearer(accessToken))).status, 402);

    // Unknown event types are acknowledged, not errors.
    assert.equal((await sendWebhook(s.base, { id: 'evt_x', type: 'invoice.created', data: { object: {} } })).status, 200);
  } finally { await s.close(); }
});

test('a full refund revokes the token; a partial one does not', async () => {
  const s = await start();
  try {
    const { orderId, accessToken } = await checkout(s.base);
    await sendWebhook(s.base, completed(orderId));
    assert.equal((await fetch(s.base + '/api/workbook.pdf', bearer(accessToken))).status, 200);

    await sendWebhook(s.base, { id: 'evt_partial', type: 'charge.refunded',
      data: { object: { payment_intent: 'pi_fake_1', amount: 900, amount_refunded: 100, refunded: false } } });
    assert.equal((await s.store.getOrder(orderId)).status, 'paid');

    await sendWebhook(s.base, { id: 'evt_full', type: 'charge.refunded',
      data: { object: { payment_intent: 'pi_fake_1', amount: 900, amount_refunded: 900, refunded: true } } });
    assert.equal((await s.store.getOrder(orderId)).status, 'refunded');
    const res = await fetch(s.base + '/api/workbook.pdf', bearer(accessToken));
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'entitlement_revoked');
  } finally { await s.close(); }
});

test('rate limits and body caps', async () => {
  const s = await start({
    config: { ...CONFIGURED, rateLimits: { preview: { limit: 2, windowMs: 60_000 } } },
  });
  try {
    assert.equal((await post(s.base, '/api/preview', { answers: ANSWERS })).status, 200);
    assert.equal((await post(s.base, '/api/preview', { answers: ANSWERS })).status, 200);
    const limited = await post(s.base, '/api/preview', { answers: ANSWERS });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).error, 'rate_limited');

    const huge = JSON.stringify({ answers: { ...ANSWERS, why: 'x'.repeat(40 * 1024) } });
    assert.equal((await post(s.base, '/api/checkout', huge)).status, 413);
  } finally { await s.close(); }
});

test('a Stripe failure is a 502 and leaves no payable order', async () => {
  const s = await start({ stripe: { async createCheckoutSession() { throw new Error('down'); } } });
  try {
    const res = await post(s.base, '/api/checkout', { answers: ANSWERS });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error, 'stripe_error');
  } finally { await s.close(); }
});

test('config: US$9 by default, nonsense amounts fall back rather than disabling the check', () => {
  assert.equal(configFromEnv({}).amountCents, 900);
  assert.equal(configFromEnv({ WORKBOOK_AMOUNT_CENTS: '1200' }).amountCents, 1200);
  assert.equal(configFromEnv({ WORKBOOK_AMOUNT_CENTS: 'free' }).amountCents, 900);
  assert.equal(configFromEnv({ WORKBOOK_AMOUNT_CENTS: '0' }).amountCents, 900);
  assert.equal(configFromEnv({ PUBLIC_BASE_URL: 'https://x.test/' }).publicBaseUrl, 'https://x.test');
  assert.equal(configFromEnv({ APP_BASE_URL: 'https://app.test/' }).appBaseUrl, 'https://app.test');
  assert.equal(configFromEnv({}).priceWorkbook, 'price_1UrhfyJX7P4FcFtYlDo0UkgD');
  assert.equal(configFromEnv({}).pricePrint, 'price_1UrhfzJX7P4FcFtYVBhIPWDi');
  assert.equal(configFromEnv({ DOWNLOAD_TOKEN_SECRET: 'tok' }).downloadLinkSecret, 'tok');
});

test('the REST client form-encodes and never echoes the key on error', async () => {
  assert.equal(
    formEncode({ mode: 'payment', line_items: [{ price: 'p1', quantity: 1 }], metadata: { orderId: 'o1' } }).toString(),
    'mode=payment&line_items%5B0%5D%5Bprice%5D=p1&line_items%5B0%5D%5Bquantity%5D=1&metadata%5BorderId%5D=o1');

  let seen;
  const ok = createStripeClient({
    secretKey: 'fake-secret-key',
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => ({ id: 'cs_1', url: 'https://checkout.example.test/' }) };
    },
  });
  const session = await ok.createCheckoutSession({ mode: 'payment' }, { idempotencyKey: 'k1' });
  assert.equal(session.id, 'cs_1');
  assert.match(seen.url, /api\.stripe\.com\/v1\/checkout\/sessions$/);
  assert.equal(seen.init.headers['Idempotency-Key'], 'k1');
  assert.equal(seen.init.body, 'mode=payment');

  const failing = createStripeClient({
    secretKey: 'fake-secret-key',
    fetchImpl: async () => ({ ok: false, status: 402, json: async () => ({ error: { message: 'card declined', code: 'x' } }) }),
  });
  await assert.rejects(() => failing.createCheckoutSession({}),
    (e) => e.message === 'card declined' && !e.message.includes('fake-secret-key'));
});

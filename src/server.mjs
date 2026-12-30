// Workbook factory server: skins list, free preview PDF, one-time Stripe
// Checkout, signature-verified webhook, token-gated full PDF, static files.
// Node built-ins only, zero dependencies. No accounts, no subscription code
// anywhere: pay once, get a PDF.
//
// Adapted from the FitYear till (fityear-build/docs/STRIPE_LAYER.md),
// simplified: ONE one-time price for all workbooks (STRIPE_PRICE_WORKBOOK),
// no founding tier, no cap. What is kept, because it is the whole point:
//   - Paid generation is server-side only, from answers stored at checkout.
//     Stripe receives the orderId and nothing else about the buyer.
//   - The access token is 32 random bytes, returned once, stored only as a
//     SHA-256 hash, inactive until a verified webhook marks the order paid.
//     It never appears in the Stripe success URL or in Stripe metadata.
//     A full refund revokes it; a partial refund does not.
//   - Webhook: raw body, HMAC SHA-256, 5-minute tolerance, timing-safe
//     compare, idempotent by event id, amount/currency checked against what
//     the order was priced at.
//   - Per-IP rate limits, body caps, security headers, no CORS at all,
//     no-store on every API response.
//
// createApp({ store, stripe, fetchImpl, workbook, skins, config, now })
//   -> (req, res) handler.
// `workbook` is src/workbook.mjs ({ validateAnswers, generateWorkbookPdf })
// and `skins` is src/skins.mjs ({ listSkins }); both are injected by main.mjs
// so tests can use small fakes and this file never imports the engine.
// `stripe` may be a client object, or `fetchImpl` a fetch for the REST
// client; with neither, a client is built from config. `now` returns epoch
// ms and is injectable for tests.
//
// SINGLE INSTANCE ONLY: the JSON file store and the in-memory rate limits
// are correct for exactly one process (see store.mjs).

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryStore } from './store.mjs';
import { createStripeClient, verifyWebhookSignature } from './stripe.mjs';
import { downloadUrl, sendDownloadEmail, verifyDownloadToken } from './email.mjs';
import { isGuideAnswers } from './guide.mjs';
import { retrieveCheckoutSession } from './stripeSession.mjs';

const DEFAULT_PUBLIC_DIR = resolve(fileURLToPath(new URL('../public', import.meta.url)));

export const DEFAULT_PRICE_DIGITAL = 'price_1UrhfyJX7P4FcFtYlDo0UkgD';
export const DEFAULT_PRICE_PRINT = 'price_1UrhfzJX7P4FcFtYVBhIPWDi';

export const DEFAULTS = Object.freeze({
  // US$9 digital / US$29 print. These must match the Stripe prices, or the
  // amount check will (correctly) refuse to grant.
  amountCents: 900,
  printAmountCents: 2900,
  currency: 'usd',
  checkoutSessionTtlMs: 31 * 60 * 1000, // Stripe requires >= 30 minutes
  webhookToleranceSec: 300,
  maxBodyBytes: 32 * 1024,
  maxWebhookBodyBytes: 512 * 1024,
  trustProxy: false,
  successPath: '/success',
  cancelPath: '/?checkout=cancelled',
  rateLimits: Object.freeze({
    preview: Object.freeze({ limit: 20, windowMs: 10 * 60 * 1000 }),
    checkout: Object.freeze({ limit: 10, windowMs: 10 * 60 * 1000 }),
    download: Object.freeze({ limit: 30, windowMs: 10 * 60 * 1000 }),
  }),
});

export function configFromEnv(env = process.env) {
  const amount = Number(env.WORKBOOK_AMOUNT_CENTS);
  return {
    ...DEFAULTS,
    stripeSecretKey: env.STRIPE_SECRET_KEY || '',
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    priceWorkbook: env.STRIPE_PRICE_WORKBOOK || DEFAULT_PRICE_DIGITAL,
    pricePrint: env.STRIPE_PRICE_PRINT || DEFAULT_PRICE_PRINT,
    // Unset or nonsense falls back to the US$9 default rather than disabling
    // the webhook amount check.
    amountCents: Number.isInteger(amount) && amount > 0 ? amount : DEFAULTS.amountCents,
    printAmountCents: DEFAULTS.printAmountCents,
    publicBaseUrl: (env.APP_BASE_URL || env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
    appBaseUrl: (env.APP_BASE_URL || env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
    port: Number(env.PORT || 3000),
    dataFile: env.DATA_FILE || '',
    trustProxy: env.TRUST_PROXY === '1',
    tursoDatabaseUrl: env.TURSO_DATABASE_URL || '',
    tursoAuthToken: env.TURSO_AUTH_TOKEN || '',
    resendApiKey: env.RESEND_API_KEY || '',
    emailFrom: env.EMAIL_FROM || '',
    downloadLinkSecret: env.DOWNLOAD_TOKEN_SECRET || env.DOWNLOAD_LINK_SECRET || '',
  };
}

// Names (never values) of the env vars checkout needs but does not have.
// Price IDs and the public base URL have defaults, so only the secret key
// is required to start Checkout. Webhook and Resend stay optional.
export function missingStripeEnv(config) {
  const missing = [];
  if (!config.stripeSecretKey) missing.push('STRIPE_SECRET_KEY');
  return missing;
}

export function requestBaseUrl(req, config = {}) {
  const configured = (config.appBaseUrl || config.publicBaseUrl || '').replace(/\/+$/, '');
  if (configured) return configured;
  const forwardedHost = typeof req?.headers?.['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host'].split(',')[0].trim() : '';
  const host = forwardedHost || req?.headers?.host || '';
  if (!host || /[\s/]/.test(host)) return '';
  const forwardedProto = typeof req?.headers?.['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim() : '';
  const proto = forwardedProto || 'http';
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function cleanTier(value) {
  return value === 'print' ? 'print' : 'digital';
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

export const sha256Hex = (s) => createHash('sha256').update(s).digest('hex');

function securityHeaders(res, { api }) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // No CORS headers at all: same-origin only by default.
  res.setHeader('Content-Security-Policy', api
    ? "default-src 'none'; frame-ancestors 'none'"
    : "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
}

function sendJson(res, status, body) {
  securityHeaders(res, { api: true });
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const fail = (res, status, error, message, extra = {}) =>
  sendJson(res, status, { error, message, ...extra });

async function readBody(req, maxBytes) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      // Keep draining but stop buffering, so the client still gets a clean
      // 413 instead of a reset socket; give up entirely on absurd bodies.
      tooLarge = true;
      chunks.length = 0;
      if (size > maxBytes + 4 * 1024 * 1024) { req.destroy(); break; }
      continue;
    }
    chunks.push(chunk);
  }
  if (tooLarge) {
    const err = new Error('body too large');
    err.code = 'BODY_TOO_LARGE';
    throw err;
  }
  return Buffer.concat(chunks);
}

// Download filenames come from a validated skin slug, but stay defensive:
// nothing user-shaped ever reaches a header.
const safeSlug = (s) => (/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(s ?? '')) ? String(s) : 'workbook');

function sendPdf(res, pdf, filename) {
  const body = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
  securityHeaders(res, { api: true });
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function createApp({
  store = createMemoryStore(), stripe, fetchImpl, workbook, skins, guides, config = {}, now = () => Date.now(),
  log = console,
} = {}) {
  if (!workbook?.validateAnswers || !workbook?.generateWorkbookPdf) {
    throw new Error('createApp requires an injected workbook engine (src/workbook.mjs)');
  }
  const listSkins = typeof skins === 'function' ? skins : skins?.listSkins;
  if (!listSkins) throw new Error('createApp requires injected skins (src/skins.mjs)');
  const listGuides = typeof guides === 'function' ? guides : guides?.listGuides;
  const guideEngine = guides && typeof guides === 'object' ? guides : null;
  const cfg = { ...DEFAULTS, ...config, rateLimits: { ...DEFAULTS.rateLimits, ...(config.rateLimits ?? {}) } };
  const publicDir = cfg.publicDir ? resolve(cfg.publicDir) : DEFAULT_PUBLIC_DIR;
  let stripeClient = stripe ?? null;
  const getStripe = () => (stripeClient ??= createStripeClient({
    secretKey: cfg.stripeSecretKey,
    ...(fetchImpl ? { fetchImpl } : {}),
  }));

  // Fixed-window per-IP rate limits. In-memory, so per instance (documented).
  // Behind a reverse proxy the socket address is the proxy, so every visitor
  // shares one bucket unless trustProxy is on; only enable that when the
  // proxy is trusted to set X-Forwarded-For itself.
  const buckets = new Map(); // `${name}:${ip}` -> { count, windowStart }
  function rateLimited(name, ip) {
    const { limit, windowMs } = cfg.rateLimits[name];
    const key = `${name}:${ip}`;
    const t = now();
    let b = buckets.get(key);
    if (!b || t - b.windowStart >= windowMs) {
      b = { count: 0, windowStart: t };
      buckets.set(key, b);
      if (buckets.size > 10000) { // opportunistic prune
        for (const [k, v] of buckets) if (t - v.windowStart >= windowMs) buckets.delete(k);
      }
    }
    b.count += 1;
    return b.count > limit;
  }

  const clientIp = (req) => {
    if (cfg.trustProxy) {
      const fwd = req.headers['x-forwarded-for'];
      if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
    }
    return req.socket?.remoteAddress ?? 'unknown';
  };

  async function readJson(req, res) {
    let raw;
    try {
      raw = await readBody(req, cfg.maxBodyBytes);
    } catch {
      fail(res, 413, 'body_too_large', 'Request body too large.');
      return null;
    }
    try {
      const parsed = JSON.parse(raw.toString('utf8') || '{}');
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
      return parsed;
    } catch {
      fail(res, 400, 'invalid_json', 'Request body must be a JSON object.');
      return null;
    }
  }

  function rawAnswers(input) {
    return input?.answers ?? input;
  }

  function wantsGuide(input) {
    return Boolean(guideEngine?.validateGuideAnswers && isGuideAnswers(rawAnswers(input)));
  }

  // The engine owns validation: validateAnswers(input) returns normalised
  // answers or throws an error with .status = 422 (and optionally .errors).
  // Accepts { answers: {...} } or the answers object itself.
  // Returns normalised answers, or null after replying.
  function validate(res, input) {
    try {
      if (wantsGuide(input)) return guideEngine.validateGuideAnswers(rawAnswers(input));
      return workbook.validateAnswers(rawAnswers(input));
    } catch (e) {
      if (e?.status === 422) {
        fail(res, 422, 'invalid_answers', e.message || 'Some answers are missing or invalid.',
          Array.isArray(e.errors) ? { errors: e.errors } : {});
        return null;
      }
      throw e;
    }
  }

  async function makePdf(answers, { preview }) {
    if (answers?.product === 'lazy-guide' || answers?.guide) {
      if (!guideEngine?.generateGuidePdf) throw new Error('guide engine missing');
      return guideEngine.generateGuidePdf(answers, { preview });
    }
    return workbook.generateWorkbookPdf(answers, { preview });
  }

  function pdfSlug(answers) {
    return safeSlug(answers?.guide || answers?.skin);
  }

  async function orderFromToken(req) {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m) return { error: [401, 'missing_token', 'An access token is required.'] };
    const order = await store.getOrderByTokenHash(sha256Hex(m[1].trim()));
    if (!order) return { error: [401, 'invalid_token', 'That access token is not recognised.'] };
    return { order };
  }

  async function handlePreview(req, res) {
    if (rateLimited('preview', clientIp(req))) return fail(res, 429, 'rate_limited', 'Too many previews; try again in a few minutes.');
    const input = await readJson(req, res);
    if (!input) return;
    const answers = validate(res, input);
    if (!answers) return;
    const pdf = await makePdf(answers, { preview: true });
    return sendPdf(res, pdf, `${pdfSlug(answers)}-preview.pdf`);
  }

  async function handleCheckout(req, res) {
    if (rateLimited('checkout', clientIp(req))) return fail(res, 429, 'rate_limited', 'Too many checkout attempts; try again in a few minutes.');
    const input = await readJson(req, res);
    if (!input) return;
    const answers = validate(res, input);
    if (!answers) return;
    const missing = missingStripeEnv(cfg);
    if (missing.length) {
      return fail(res, 503, 'stripe_not_configured', 'Payments are not configured yet.', { missing });
    }
    const baseUrl = requestBaseUrl(req, cfg);
    if (!baseUrl) {
      return fail(res, 503, 'stripe_not_configured', 'Payments are not configured yet.', { missing: ['APP_BASE_URL'] });
    }

    const tier = cleanTier(input?.tier ?? answers.tier);
    const amountCents = tier === 'print' ? cfg.printAmountCents : cfg.amountCents;
    const priceId = tier === 'print'
      ? (cfg.pricePrint || DEFAULT_PRICE_PRINT)
      : (cfg.priceWorkbook || DEFAULT_PRICE_DIGITAL);
    const accessToken = randomBytes(32).toString('base64url');
    const order = await store.createOrder({
      id: `ord_${randomUUID()}`,
      answers, // stored here, server-side; Stripe never sees them
      amountCents,
      currency: cfg.currency,
      accessTokenHash: sha256Hex(accessToken),
      nowMs: now(),
      tier,
    });

    let session;
    try {
      session = await getStripe().createCheckoutSession({
        mode: 'payment', // one-time only, never a subscription
        line_items: [{ price: priceId, quantity: 1 }], // price chosen by the server
        client_reference_id: order.id,
        metadata: { orderId: order.id }, // orderId ONLY: answers stay on this server
        payment_intent_data: { metadata: { orderId: order.id } },
        expires_at: Math.floor((now() + cfg.checkoutSessionTtlMs) / 1000),
        success_url: `${baseUrl}${cfg.successPath}?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}${cfg.cancelPath}`,
      }, { idempotencyKey: `workbook-checkout-${order.id}` });
    } catch {
      await store.updateOrder(order.id, { status: 'checkout_failed' });
      return fail(res, 502, 'stripe_error', 'Could not start checkout. Please try again.');
    }
    await store.updateOrder(order.id, { checkoutSessionId: session.id });

    // The token is returned once, here. It is inactive until the webhook
    // confirms payment, and only its hash is stored. The browser must keep
    // it (localStorage) before redirecting, because it is deliberately not
    // in the return URL. No accounts means no self-service recovery if the
    // browser is cleared before downloading; the frontend says so.
    return sendJson(res, 200, {
      orderId: order.id,
      amountCents: order.amountCents,
      currency: order.currency,
      checkoutUrl: session.url,
      accessToken,
    });
  }

  async function emailPaidOrder(order) {
    const to = order?.email || order?.answers?.email;
    if (!to || order.emailSentAt) return;
    const baseUrl = cfg.appBaseUrl || cfg.publicBaseUrl;
    if (!cfg.downloadLinkSecret || !baseUrl) {
      log.warn?.('Download email skipped (DOWNLOAD_TOKEN_SECRET or APP_BASE_URL unset).');
      return;
    }
    const title = order.answers?.guide || order.answers?.skin || 'your PDF';
    const url = downloadUrl(baseUrl, order.id, cfg.downloadLinkSecret);
    const result = await sendDownloadEmail({
      config: cfg,
      fetchImpl: fetchImpl ?? globalThis.fetch,
      to,
      name: order.answers?.name,
      title,
      url,
      log,
    });
    if (result.sent) await store.updateOrder(order.id, { emailSentAt: now() });
  }

  async function markPaidFromSession(session) {
    const orderId = session.client_reference_id || session.metadata?.orderId;
    const order = orderId ? await store.getOrder(orderId) : null;
    if (!order || order.status === 'paid' || order.status === 'refunded') return;
    if (session.payment_status !== 'paid') return;
    if (order.checkoutSessionId && session.id && order.checkoutSessionId !== session.id) return;
    // Defence in depth: the session must be for the amount and currency this
    // order was priced at (WORKBOOK_AMOUNT_CENTS, default 900, usd), when
    // Stripe reports them. A discounted or wrong-currency price grants
    // nothing, which is why promo codes must stay off.
    if (session.amount_total != null && session.amount_total !== order.amountCents) return;
    if (session.currency && String(session.currency).toLowerCase() !== order.currency) return;
    const paid = await store.updateOrder(order.id, {
      status: 'paid',
      paidAt: now(),
      paymentIntentId: typeof session.payment_intent === 'string'
        ? session.payment_intent : session.payment_intent?.id ?? order.paymentIntentId,
      checkoutSessionId: session.id ?? order.checkoutSessionId,
    });
    await emailPaidOrder(paid ?? { ...order, status: 'paid' });
  }

  async function applyWebhookEvent(event) {
    const obj = event.data?.object ?? {};
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await markPaidFromSession(obj);
        break;
      case 'checkout.session.expired': {
        const orderId = obj.client_reference_id || obj.metadata?.orderId;
        const order = orderId ? await store.getOrder(orderId) : null;
        if (order?.status === 'pending') await store.updateOrder(order.id, { status: 'expired' });
        break;
      }
      case 'charge.refunded': {
        const order = await store.getOrderByPaymentIntent(
          typeof obj.payment_intent === 'string' ? obj.payment_intent : obj.payment_intent?.id);
        if (!order) break;
        const fullyRefunded = obj.refunded === true
          || (obj.amount != null && obj.amount_refunded >= obj.amount);
        if (fullyRefunded && order.status === 'paid') {
          await store.updateOrder(order.id, { status: 'refunded', refundedAt: now() });
        }
        break;
      }
      case 'payment_intent.payment_failed': {
        const order = (obj.metadata?.orderId && await store.getOrder(obj.metadata.orderId))
          || await store.getOrderByPaymentIntent(obj.id);
        if (order && order.status === 'pending') {
          // Record only: the buyer may still retry inside the same session.
          await store.updateOrder(order.id, {
            lastPaymentFailure: {
              at: now(),
              code: obj.last_payment_error?.code ?? null,
              message: obj.last_payment_error?.message ?? null,
            },
          });
        }
        break;
      }
      default:
        break; // unknown events are acknowledged, not errors
    }
  }

  async function handleWebhook(req, res) {
    if (!cfg.stripeWebhookSecret) return fail(res, 503, 'stripe_not_configured', 'Webhook secret is not configured.');
    let raw;
    try {
      raw = await readBody(req, cfg.maxWebhookBodyBytes);
    } catch {
      return fail(res, 413, 'body_too_large', 'Webhook body too large.');
    }
    if (!verifyWebhookSignature(raw, req.headers['stripe-signature'], cfg.stripeWebhookSecret,
      { nowMs: now(), toleranceSec: cfg.webhookToleranceSec })) {
      return fail(res, 400, 'invalid_signature', 'Webhook signature verification failed.');
    }
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch {
      return fail(res, 400, 'invalid_json', 'Webhook body is not JSON.');
    }
    if (!event?.id || !event?.type) return fail(res, 400, 'invalid_event', 'Webhook event has no id/type.');
    // Idempotent by event id. Synchronous check -> apply -> record, so a
    // duplicate delivery in this process cannot double-apply.
    if (!(await store.hasProcessedEvent(event.id))) {
      await applyWebhookEvent(event);
      await store.recordProcessedEvent(event.id);
    }
    return sendJson(res, 200, { received: true });
  }

  async function handleWorkbookPdf(req, res) {
    if (rateLimited('download', clientIp(req))) return fail(res, 429, 'rate_limited', 'Too many downloads; try again in a few minutes.');
    const { order, error } = await orderFromToken(req);
    if (error) return fail(res, ...error);
    if (order.status === 'refunded') {
      return fail(res, 403, 'entitlement_revoked', 'This order was refunded, so the workbook is no longer available.');
    }
    if (order.status !== 'paid') {
      return fail(res, 402, 'payment_required', 'Payment has not been confirmed for this order yet.');
    }
    // Full PDF, generated here from the stored answers on each authorised
    // request. The browser holds no generation logic at all.
    const pdf = await makePdf(order.answers, { preview: false });
    return sendPdf(res, pdf, `${pdfSlug(order.answers)}.pdf`);
  }

  async function fulfillCheckoutSession(sessionId) {
    const retrieve = stripe?.retrieveCheckoutSession
      ?? ((id) => retrieveCheckoutSession(id, {
        secretKey: cfg.stripeSecretKey,
        fetchImpl: fetchImpl ?? globalThis.fetch,
      }));
    const session = await retrieve(sessionId);
    const orderId = session.client_reference_id || session.metadata?.orderId;
    let order = orderId ? await store.getOrder(orderId) : null;
    if (!order && session.id && store.getOrderByCheckoutSession) {
      order = await store.getOrderByCheckoutSession(session.id);
    }
    if (!order) {
      const err = new Error('No order matches that Checkout Session.');
      err.status = 404;
      err.code = 'not_found';
      throw err;
    }
    if (order.status === 'refunded') {
      const err = new Error('This order was refunded, so the PDF is no longer available.');
      err.status = 403;
      err.code = 'entitlement_revoked';
      throw err;
    }
    if (session.payment_status !== 'paid') {
      const err = new Error('Payment has not been confirmed for this order yet.');
      err.status = 402;
      err.code = 'payment_required';
      throw err;
    }
    if (session.amount_total != null && session.amount_total !== order.amountCents) {
      const err = new Error('That payment does not match this order.');
      err.status = 402;
      err.code = 'payment_required';
      throw err;
    }
    if (session.currency && String(session.currency).toLowerCase() !== order.currency) {
      const err = new Error('That payment does not match this order.');
      err.status = 402;
      err.code = 'payment_required';
      throw err;
    }
    if (order.checkoutSessionId && session.id && order.checkoutSessionId !== session.id) {
      const err = new Error('That Checkout Session does not match this order.');
      err.status = 403;
      err.code = 'invalid_session';
      throw err;
    }
    if (order.status !== 'paid') {
      order = await store.updateOrder(order.id, {
        status: 'paid',
        paidAt: now(),
        paymentIntentId: typeof session.payment_intent === 'string'
          ? session.payment_intent : session.payment_intent?.id ?? order.paymentIntentId,
        checkoutSessionId: session.id ?? order.checkoutSessionId,
      });
      await emailPaidOrder(order);
    }
    return order;
  }

  async function orderForFulfill(req, sessionId) {
    const { order, error } = await orderFromToken(req);
    if (error) {
      const err = new Error(error[2]);
      err.status = error[0];
      err.code = error[1];
      throw err;
    }
    if (order.checkoutSessionId && sessionId && order.checkoutSessionId !== sessionId) {
      const err = new Error('That Checkout Session does not match this order.');
      err.status = 403;
      err.code = 'invalid_session';
      throw err;
    }
    return fulfillCheckoutSession(sessionId);
  }

  async function handleFulfill(req, res, url) {
    if (rateLimited('download', clientIp(req))) return fail(res, 429, 'rate_limited', 'Too many downloads; try again in a few minutes.');
    if (!cfg.stripeSecretKey && !stripe?.retrieveCheckoutSession) {
      return fail(res, 503, 'stripe_not_configured', 'Payments are not configured yet.', { missing: ['STRIPE_SECRET_KEY'] });
    }
    const sessionId = url.searchParams.get('session_id') || '';
    try {
      const order = await orderForFulfill(req, sessionId);
      return sendJson(res, 200, {
        orderId: order.id,
        status: order.status,
        skin: order.answers?.skin ?? null,
        guide: order.answers?.guide ?? null,
        tier: order.tier ?? 'digital',
        filename: `${pdfSlug(order.answers)}.pdf`,
      });
    } catch (e) {
      return fail(res, e.status || 502, e.code || 'stripe_error', e.message || 'Could not verify that payment.');
    }
  }

  async function handleFulfillPdf(req, res, url) {
    if (rateLimited('download', clientIp(req))) return fail(res, 429, 'rate_limited', 'Too many downloads; try again in a few minutes.');
    if (!cfg.stripeSecretKey && !stripe?.retrieveCheckoutSession) {
      return fail(res, 503, 'stripe_not_configured', 'Payments are not configured yet.', { missing: ['STRIPE_SECRET_KEY'] });
    }
    const sessionId = url.searchParams.get('session_id') || '';
    try {
      const order = await orderForFulfill(req, sessionId);
      const pdf = await makePdf(order.answers, { preview: false });
      return sendPdf(res, pdf, `${pdfSlug(order.answers)}.pdf`);
    } catch (e) {
      return fail(res, e.status || 502, e.code || 'stripe_error', e.message || 'Could not verify that payment.');
    }
  }

  async function handleSignedDownload(req, res, url) {
    if (rateLimited('download', clientIp(req))) return fail(res, 429, 'rate_limited', 'Too many downloads; try again in a few minutes.');
    if (!cfg.downloadLinkSecret) {
      return fail(res, 503, 'download_not_configured', 'Download links are not configured yet.');
    }
    const orderId = url.searchParams.get('orderId') || '';
    const sig = url.searchParams.get('sig') || '';
    if (!orderId || !verifyDownloadToken(orderId, sig, cfg.downloadLinkSecret)) {
      return fail(res, 403, 'invalid_download_link', 'That download link is not valid.');
    }
    const order = await store.getOrder(orderId);
    if (!order) return fail(res, 404, 'not_found', 'Not found.');
    if (order.status === 'refunded') {
      return fail(res, 403, 'entitlement_revoked', 'This order was refunded, so the PDF is no longer available.');
    }
    if (order.status !== 'paid') {
      return fail(res, 402, 'payment_required', 'Payment has not been confirmed for this order yet.');
    }
    const pdf = await makePdf(order.answers, { preview: false });
    return sendPdf(res, pdf, `${pdfSlug(order.answers)}.pdf`);
  }

  async function serveStatic(req, res, pathname) {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { return fail(res, 400, 'bad_path', 'Bad path.'); }
    if (rel === '/') rel = '/index.html';
    if (rel.split('/').some((p) => p.startsWith('.') && p.length > 1)) {
      return fail(res, 404, 'not_found', 'Not found.'); // no dotfiles
    }
    let filePath = resolve(join(publicDir, normalize(rel)));
    if (filePath !== publicDir && !filePath.startsWith(publicDir + sep)) {
      return fail(res, 404, 'not_found', 'Not found.'); // no traversal
    }
    let info;
    try {
      info = await stat(filePath);
    } catch {
      // The single-page frontend handles the Stripe return itself.
      if (rel !== '/success.html' && rel !== '/success') return fail(res, 404, 'not_found', 'Not found.');
      filePath = join(publicDir, 'index.html');
      try { info = await stat(filePath); } catch { return fail(res, 404, 'not_found', 'Not found.'); }
    }
    if (!info.isFile()) return fail(res, 404, 'not_found', 'Not found.');
    securityHeaders(res, { api: false });
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-cache',
    });
    return res.end(req.method === 'HEAD' ? undefined : await readFile(filePath));
  }

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const { pathname } = url;
      const route = `${req.method} ${pathname}`;

      if (route === 'GET /api/health') {
        return sendJson(res, 200, {
          ok: true, service: 'workbook-factory',
          stripeConfigured: missingStripeEnv(cfg).length === 0,
        });
      }
      if (route === 'GET /api/skins') {
        return sendJson(res, 200, {
          skins: listSkins(),
          amountCents: cfg.amountCents,
          printAmountCents: cfg.printAmountCents,
          currency: cfg.currency,
        });
      }
      if (route === 'GET /api/guides') {
        return sendJson(res, 200, {
          guides: listGuides ? listGuides() : [],
          amountCents: cfg.amountCents,
          printAmountCents: cfg.printAmountCents,
          currency: cfg.currency,
        });
      }
      if (route === 'POST /api/preview') return await handlePreview(req, res);
      if (route === 'POST /api/checkout') return await handleCheckout(req, res);
      if (route === 'POST /api/stripe/webhook') return await handleWebhook(req, res);
      if (route === 'GET /api/order-status') {
        const { order, error } = await orderFromToken(req);
        // A token that does not match the asked-about order learns nothing
        // about whether that order exists. With no orderId asked, the token
        // alone identifies its own order.
        const asked = url.searchParams.get('orderId');
        if (error || (asked && order.id !== asked)) return fail(res, 404, 'not_found', 'Not found.');
        const status = { orderId: order.id, status: order.status, skin: order.answers?.skin ?? null };
        if (order.answers?.guide) status.guide = order.answers.guide;
        return sendJson(res, 200, status);
      }
      if (route === 'GET /api/workbook.pdf') return await handleWorkbookPdf(req, res);
      if (req.method === 'GET' && pathname === '/api/download') return await handleSignedDownload(req, res, url);
      if (req.method === 'GET' && pathname === '/api/fulfill') return await handleFulfill(req, res, url);
      if (req.method === 'GET' && pathname === '/api/fulfill.pdf') return await handleFulfillPdf(req, res, url);
      if (pathname.startsWith('/api/')) return fail(res, 404, 'not_found', 'Not found.');
      if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, pathname);
      return fail(res, 405, 'method_not_allowed', 'Method not allowed.');
    } catch {
      if (!res.headersSent) return fail(res, 500, 'internal_error', 'Something went wrong.');
      return res.end();
    }
  };
}

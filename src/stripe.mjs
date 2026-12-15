// Minimal Stripe REST client: form-encoded fetch, no SDK, no dependencies.
// Adapted from the FitYear one-time till (fityear-build/docs/STRIPE_LAYER.md),
// simplified to one price for every workbook. `fetchImpl` is injectable so
// tests never touch the network and no real key is ever needed there.

import { createHmac, timingSafeEqual } from 'node:crypto';

const STRIPE_API = 'https://api.stripe.com/v1';

// Stripe wants application/x-www-form-urlencoded with bracket notation,
// e.g. line_items[0][price]=price_...&metadata[orderId]=...
export function formEncode(value, prefix = '', out = new URLSearchParams()) {
  if (value === null || value === undefined) return out;
  if (Array.isArray(value)) {
    value.forEach((v, i) => formEncode(v, `${prefix}[${i}]`, out));
  } else if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      formEncode(v, prefix ? `${prefix}[${k}]` : k, out);
    }
  } else {
    out.append(prefix, String(value));
  }
  return out;
}

export function createStripeClient({ secretKey, fetchImpl = globalThis.fetch } = {}) {
  return {
    async createCheckoutSession(params, { idempotencyKey } = {}) {
      const res = await fetchImpl(`${STRIPE_API}/checkout/sessions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: formEncode(params).toString(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Surface Stripe's error code/message, never the secret key.
        const err = new Error(data?.error?.message || `Stripe request failed (${res.status})`);
        err.stripeCode = data?.error?.code || null;
        err.status = res.status;
        throw err;
      }
      return data; // { id, url, ... }
    },
  };
}

// Verify a Stripe-Signature header ("t=<unix>,v1=<hex>[,v1=<hex>]") against
// the RAW request body. HMAC SHA-256 over "<t>.<rawBody>", timestamp
// tolerance, timing-safe comparison. Returns true/false, never throws on
// malformed input.
export function verifyWebhookSignature(rawBody, header, secret, { nowMs = Date.now(), toleranceSec = 300 } = {}) {
  if (!secret || typeof header !== 'string') return false;
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === 't') timestamp = val;
    else if (key === 'v1') signatures.push(val);
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > toleranceSec) return false;

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody));
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(body)
    .digest();
  return signatures.some((sig) => {
    if (!/^[0-9a-fA-F]+$/.test(sig) || sig.length % 2) return false;
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

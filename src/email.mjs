// Download-link signing and optional Resend delivery.
// HMAC is over orderId only. Buyer answers and email never go to Stripe.
// When RESEND_API_KEY or EMAIL_FROM is unset, sending is skipped and logged.

import { createHmac, timingSafeEqual } from 'node:crypto';

const RESEND_API = 'https://api.resend.com/emails';

export function signDownloadToken(orderId, secret) {
  if (!secret || !orderId) return '';
  return createHmac('sha256', secret).update(String(orderId)).digest('base64url');
}

export function verifyDownloadToken(orderId, token, secret) {
  if (!secret || !orderId || typeof token !== 'string' || !token) return false;
  const expected = Buffer.from(signDownloadToken(orderId, secret));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function downloadPath(orderId, secret) {
  const sig = signDownloadToken(orderId, secret);
  return `/api/download?orderId=${encodeURIComponent(orderId)}&sig=${encodeURIComponent(sig)}`;
}

export function downloadUrl(baseUrl, orderId, secret) {
  const origin = String(baseUrl || '').replace(/\/+$/, '');
  return `${origin}${downloadPath(orderId, secret)}`;
}

export function missingEmailEnv(config) {
  const missing = [];
  if (!config.resendApiKey) missing.push('RESEND_API_KEY');
  if (!config.emailFrom) missing.push('EMAIL_FROM');
  if (!config.downloadLinkSecret) missing.push('DOWNLOAD_TOKEN_SECRET');
  return missing;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildDownloadEmail({ to, name, title, url }) {
  const safeName = name || 'there';
  const safeTitle = title || 'your PDF';
  const subject = `Your download link: ${safeTitle}`;
  const text =
    `Hello ${safeName},\n\n` +
    `Thank you for your purchase. Your PDF is ready:\n${url}\n\n` +
    `This link works while the order is paid. A full refund turns it off.\n` +
    `This guide is a planning list. It makes no promise of clients, income, or results.\n`;
  const html =
    `<p>Hello ${escapeHtml(safeName)},</p>` +
    `<p>Thank you for your purchase. Your PDF is ready:</p>` +
    `<p><a href="${escapeHtml(url)}">Download ${escapeHtml(safeTitle)}</a></p>` +
    `<p>This link works while the order is paid. A full refund turns it off.</p>` +
    `<p>This guide is a planning list. It makes no promise of clients, income, or results.</p>`;
  return { to, subject, text, html };
}

/**
 * Send one email through Resend's HTTP API.
 * Returns { sent: true } or { sent: false, skipped|error }.
 * Never throws: a mail failure must not undo a verified payment.
 */
export async function sendDownloadEmail({
  config, fetchImpl = globalThis.fetch, to, name, title, url, log = console,
} = {}) {
  const missing = missingEmailEnv(config);
  if (missing.length) {
    log.warn?.(`Email skipped (missing: ${missing.join(', ')}).`);
    return { sent: false, skipped: true, missing };
  }
  if (!to || !url) {
    log.warn?.('Email skipped (no recipient or download URL).');
    return { sent: false, skipped: true };
  }
  const payload = buildDownloadEmail({ to, name, title, url });
  try {
    const res = await fetchImpl(RESEND_API, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.emailFrom,
        to: [to],
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      log.error?.(`Resend refused the download email (${res.status}). ${detail}`.trim());
      return { sent: false, error: `resend_${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    log.error?.(`Resend request failed: ${err?.message || err}`);
    return { sent: false, error: 'resend_network' };
  }
}

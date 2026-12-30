// Retrieve a Checkout Session without changing Muse's stripe.mjs contract.

const STRIPE_API = 'https://api.stripe.com/v1';

export async function retrieveCheckoutSession(sessionId, { secretKey, fetchImpl = globalThis.fetch } = {}) {
  if (!secretKey) throw new Error('STRIPE_SECRET_KEY is required to verify a Checkout Session');
  if (!/^cs_[A-Za-z0-9_]+$/.test(String(sessionId || ''))) {
    const err = new Error('Invalid Checkout Session id');
    err.status = 400;
    throw err;
  }
  const res = await fetchImpl(`${STRIPE_API}/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Stripe request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

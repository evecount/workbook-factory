// Order / entitlement store for the workbook factory.
//
// One one-time price for every workbook, so unlike FitYear there is no tier,
// no founding cap and no reservation arithmetic here. What stays is the part
// that matters: answers stored server-side (never sent to Stripe), only the
// SHA-256 hash of the access token at rest, and a synchronous webhook
// check-event -> mutate -> record-event sequence so a duplicate delivery in
// this process cannot double-apply.
//
// Interface (all methods synchronous in these implementations; a database
// replacement must preserve that webhook sequence, e.g. with a transaction):
//   createOrder({ id, answers, amountCents, currency, accessTokenHash, nowMs })
//       -> order
//   getOrder(orderId)                 -> order | null
//   getOrderByTokenHash(hash)         -> order | null
//   getOrderByPaymentIntent(id)       -> order | null
//   updateOrder(orderId, patch)       -> order | null
//   hasProcessedEvent(eventId)        -> boolean
//   recordProcessedEvent(eventId)     -> void
//
// An order is a plain JSON object:
//   { id, answers, amountCents, currency, status, accessTokenHash, createdAt,
//     checkoutSessionId, paymentIntentId, paidAt, refundedAt,
//     lastPaymentFailure }
// status: 'pending' | 'paid' | 'expired' | 'refunded' | 'checkout_failed'
// The raw access token is NEVER stored, only its SHA-256 hash.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

class BaseStore {
  constructor() {
    this.orders = new Map();
    this.processedEvents = new Set();
  }

  persist() {}

  createOrder({ id, answers, amountCents, currency = 'usd', accessTokenHash, nowMs }) {
    if (this.orders.has(id)) throw new Error(`duplicate order id ${id}`);
    const order = {
      id,
      answers: structuredClone(answers),
      amountCents,
      currency,
      status: 'pending',
      accessTokenHash,
      createdAt: nowMs,
      checkoutSessionId: null,
      paymentIntentId: null,
      paidAt: null,
      refundedAt: null,
      lastPaymentFailure: null,
    };
    this.orders.set(id, order);
    this.persist();
    return structuredClone(order);
  }

  getOrder(orderId) {
    const o = this.orders.get(orderId);
    return o ? structuredClone(o) : null;
  }

  getOrderByTokenHash(hash) {
    for (const o of this.orders.values()) {
      if (o.accessTokenHash === hash) return structuredClone(o);
    }
    return null;
  }

  getOrderByPaymentIntent(paymentIntentId) {
    if (!paymentIntentId) return null;
    for (const o of this.orders.values()) {
      if (o.paymentIntentId === paymentIntentId) return structuredClone(o);
    }
    return null;
  }

  updateOrder(orderId, patch) {
    const o = this.orders.get(orderId);
    if (!o) return null;
    Object.assign(o, patch);
    this.persist();
    return structuredClone(o);
  }

  hasProcessedEvent(eventId) {
    return this.processedEvents.has(eventId);
  }

  recordProcessedEvent(eventId) {
    this.processedEvents.add(eventId);
    this.persist();
  }
}

export function createMemoryStore() {
  return new BaseStore();
}

// JSON file store. SINGLE INSTANCE ONLY: one process, one file, no locking
// across machines. Writes are atomic (temp file + rename, mode 0600) so a
// crash cannot leave a half-written file, but two running instances would
// clobber each other and each would rate-limit separately. Move to a real
// database (with a transaction around the webhook sequence) before scaling
// past one small service.
//
// Answers are personal text (a name, a goal, an obstacle) sitting in plain
// text in this file. Retention and deletion need a decision before launch;
// as built, orders are kept forever.
export function createFileStore(filePath) {
  const store = new BaseStore();
  if (existsSync(filePath)) {
    const data = JSON.parse(readFileSync(filePath, 'utf8'));
    for (const o of data.orders ?? []) store.orders.set(o.id, o);
    store.processedEvents = new Set(data.processedEvents ?? []);
  } else {
    mkdirSync(dirname(filePath), { recursive: true });
  }
  store.persist = () => {
    const tmp = `${filePath}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify({
      orders: [...store.orders.values()],
      processedEvents: [...store.processedEvents],
    }), { mode: 0o600 });
    renameSync(tmp, filePath);
  };
  return store;
}

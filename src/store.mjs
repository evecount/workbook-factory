// Order / entitlement store for the workbook factory.
//
// One one-time price for every workbook and guide. Answers stay server-side
// (never sent to Stripe). Only the SHA-256 hash of the access token is stored.
//
// Interface (all methods async, so a Turso HTTP store and the in-memory /
// file stores share one call shape):
//   createOrder({ id, answers, amountCents, currency, accessTokenHash, nowMs })
//       -> order
//   getOrder(orderId)                 -> order | null
//   getOrderByTokenHash(hash)         -> order | null
//   getOrderByPaymentIntent(id)       -> order | null
//   updateOrder(orderId, patch)       -> order | null
//   hasProcessedEvent(eventId)        -> boolean
//   recordProcessedEvent(eventId)     -> void
//   init()                            -> void   (Turso creates tables)
//
// An order is a plain JSON object:
//   { id, answers, amountCents, currency, status, accessTokenHash, createdAt,
//     checkoutSessionId, paymentIntentId, paidAt, refundedAt,
//     lastPaymentFailure, email, emailSentAt }
// status: 'pending' | 'paid' | 'expired' | 'refunded' | 'checkout_failed'
// The raw access token is NEVER stored, only its SHA-256 hash.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function emptyOrder({ id, answers, amountCents, currency = 'usd', accessTokenHash, nowMs }) {
  return {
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
    email: answers?.email ?? null,
    emailSentAt: null,
  };
}

class BaseStore {
  constructor() {
    this.orders = new Map();
    this.processedEvents = new Set();
  }

  persist() {}

  async init() {}

  async createOrder(input) {
    if (this.orders.has(input.id)) throw new Error(`duplicate order id ${input.id}`);
    const order = emptyOrder(input);
    this.orders.set(input.id, order);
    this.persist();
    return structuredClone(order);
  }

  async getOrder(orderId) {
    const o = this.orders.get(orderId);
    return o ? structuredClone(o) : null;
  }

  async getOrderByTokenHash(hash) {
    for (const o of this.orders.values()) {
      if (o.accessTokenHash === hash) return structuredClone(o);
    }
    return null;
  }

  async getOrderByPaymentIntent(paymentIntentId) {
    if (!paymentIntentId) return null;
    for (const o of this.orders.values()) {
      if (o.paymentIntentId === paymentIntentId) return structuredClone(o);
    }
    return null;
  }

  async updateOrder(orderId, patch) {
    const o = this.orders.get(orderId);
    if (!o) return null;
    Object.assign(o, patch);
    this.persist();
    return structuredClone(o);
  }

  async hasProcessedEvent(eventId) {
    return this.processedEvents.has(eventId);
  }

  async recordProcessedEvent(eventId) {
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
// clobber each other and each would rate-limit separately.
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

export function tursoHttpUrl(url) {
  return String(url || '')
    .trim()
    .replace(/^libsql:/i, 'https:')
    .replace(/^turso:/i, 'https:')
    .replace(/\/+$/, '');
}

function tursoArg(value) {
  if (value === null || value === undefined) return { type: 'null' };
  if (typeof value === 'number' && Number.isInteger(value)) {
    return { type: 'integer', value: String(value) };
  }
  if (typeof value === 'number') return { type: 'float', value };
  return { type: 'text', value: String(value) };
}

function decodeCell(cell) {
  if (cell == null) return null;
  if (typeof cell !== 'object') return cell;
  if (cell.type === 'null') return null;
  if (cell.type === 'integer') return Number(cell.value);
  if (cell.type === 'float') return Number(cell.value);
  if (cell.type === 'text') return cell.value;
  return cell.value ?? null;
}

function rowsFromResult(result) {
  const cols = (result?.cols ?? []).map((c) => c.name);
  return (result?.rows ?? []).map((row) => {
    const obj = {};
    row.forEach((cell, i) => { obj[cols[i]] = decodeCell(cell); });
    return obj;
  });
}

function orderFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    answers: JSON.parse(row.answers),
    amountCents: Number(row.amount_cents),
    currency: row.currency,
    status: row.status,
    accessTokenHash: row.access_token_hash,
    createdAt: row.created_at == null ? null : Number(row.created_at),
    checkoutSessionId: row.checkout_session_id,
    paymentIntentId: row.payment_intent_id,
    paidAt: row.paid_at == null ? null : Number(row.paid_at),
    refundedAt: row.refunded_at == null ? null : Number(row.refunded_at),
    lastPaymentFailure: row.last_payment_failure ? JSON.parse(row.last_payment_failure) : null,
    email: row.email,
    emailSentAt: row.email_sent_at == null ? null : Number(row.email_sent_at),
  };
}

const ORDER_COLUMNS = `id, answers, amount_cents, currency, status, access_token_hash,
  created_at, checkout_session_id, payment_intent_id, paid_at, refunded_at,
  last_payment_failure, email, email_sent_at`;

/**
 * Turso / libSQL store over the HTTP pipeline API. Zero npm dependencies.
 * Activated when TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are set.
 */
export function createTursoStore({
  url, authToken, fetchImpl = globalThis.fetch,
} = {}) {
  const base = tursoHttpUrl(url);
  if (!base || !authToken) throw new Error('Turso store needs TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.');

  async function pipeline(statements) {
    const requests = statements.map((stmt) => ({
      type: 'execute',
      stmt: {
        sql: stmt.sql,
        args: (stmt.args ?? []).map(tursoArg),
      },
    }));
    requests.push({ type: 'close' });
    const res = await fetchImpl(`${base}/v2/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ requests }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Turso request failed (${res.status})`);
    }
    const results = data.results ?? [];
    for (const item of results) {
      if (item?.type === 'error') {
        throw new Error(item.error?.message || 'Turso statement failed');
      }
    }
    return results
      .filter((item) => item?.response?.type === 'execute')
      .map((item) => item.response.result);
  }

  async function execute(sql, args = []) {
    const [result] = await pipeline([{ sql, args }]);
    return result;
  }

  const store = {
    async init() {
      await pipeline([
        { sql: `CREATE TABLE IF NOT EXISTS orders (
          id TEXT PRIMARY KEY,
          answers TEXT NOT NULL,
          amount_cents INTEGER NOT NULL,
          currency TEXT NOT NULL,
          status TEXT NOT NULL,
          access_token_hash TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          checkout_session_id TEXT,
          payment_intent_id TEXT,
          paid_at INTEGER,
          refunded_at INTEGER,
          last_payment_failure TEXT,
          email TEXT,
          email_sent_at INTEGER
        )` },
        { sql: 'CREATE INDEX IF NOT EXISTS orders_token ON orders(access_token_hash)' },
        { sql: 'CREATE INDEX IF NOT EXISTS orders_pi ON orders(payment_intent_id)' },
        { sql: `CREATE TABLE IF NOT EXISTS processed_events (
          id TEXT PRIMARY KEY,
          processed_at INTEGER NOT NULL
        )` },
      ]);
    },

    async createOrder(input) {
      const order = emptyOrder(input);
      await execute(
        `INSERT INTO orders (${ORDER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          order.id, JSON.stringify(order.answers), order.amountCents, order.currency,
          order.status, order.accessTokenHash, order.createdAt, order.checkoutSessionId,
          order.paymentIntentId, order.paidAt, order.refundedAt,
          order.lastPaymentFailure ? JSON.stringify(order.lastPaymentFailure) : null,
          order.email, order.emailSentAt,
        ],
      );
      return order;
    },

    async getOrder(orderId) {
      const result = await execute(`SELECT ${ORDER_COLUMNS} FROM orders WHERE id = ?`, [orderId]);
      return orderFromRow(rowsFromResult(result)[0] ?? null);
    },

    async getOrderByTokenHash(hash) {
      const result = await execute(
        `SELECT ${ORDER_COLUMNS} FROM orders WHERE access_token_hash = ? LIMIT 1`, [hash]);
      return orderFromRow(rowsFromResult(result)[0] ?? null);
    },

    async getOrderByPaymentIntent(paymentIntentId) {
      if (!paymentIntentId) return null;
      const result = await execute(
        `SELECT ${ORDER_COLUMNS} FROM orders WHERE payment_intent_id = ? LIMIT 1`,
        [paymentIntentId],
      );
      return orderFromRow(rowsFromResult(result)[0] ?? null);
    },

    async updateOrder(orderId, patch) {
      const current = await store.getOrder(orderId);
      if (!current) return null;
      const next = { ...current, ...patch };
      await execute(
        `UPDATE orders SET answers = ?, amount_cents = ?, currency = ?, status = ?,
          access_token_hash = ?, created_at = ?, checkout_session_id = ?,
          payment_intent_id = ?, paid_at = ?, refunded_at = ?,
          last_payment_failure = ?, email = ?, email_sent_at = ?
         WHERE id = ?`,
        [
          JSON.stringify(next.answers), next.amountCents, next.currency, next.status,
          next.accessTokenHash, next.createdAt, next.checkoutSessionId,
          next.paymentIntentId, next.paidAt, next.refundedAt,
          next.lastPaymentFailure ? JSON.stringify(next.lastPaymentFailure) : null,
          next.email ?? next.answers?.email ?? null, next.emailSentAt ?? null,
          orderId,
        ],
      );
      return next;
    },

    async hasProcessedEvent(eventId) {
      const result = await execute('SELECT id FROM processed_events WHERE id = ?', [eventId]);
      return rowsFromResult(result).length > 0;
    },

    async recordProcessedEvent(eventId) {
      await execute(
        'INSERT OR IGNORE INTO processed_events (id, processed_at) VALUES (?, ?)',
        [eventId, Date.now()],
      );
    },
  };

  return store;
}

export async function createStoreFromEnv(env = process.env, { fetchImpl } = {}) {
  if (env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN) {
    const store = createTursoStore({
      url: env.TURSO_DATABASE_URL,
      authToken: env.TURSO_AUTH_TOKEN,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    await store.init();
    return store;
  }
  if (env.DATA_FILE) return createFileStore(env.DATA_FILE);
  return createMemoryStore();
}

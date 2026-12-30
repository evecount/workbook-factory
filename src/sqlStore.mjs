// Shared SQL order store used by SQLite, Postgres and as the schema twin of Turso.

function emptyOrder({ id, answers, amountCents, currency = 'usd', accessTokenHash, nowMs, tier = 'digital' }) {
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
    tier,
  };
}

function orderFromRow(row) {
  if (!row) return null;
  const num = (v) => (v == null || v === '' ? null : Number(v));
  return {
    id: row.id,
    answers: typeof row.answers === 'string' ? JSON.parse(row.answers) : row.answers,
    amountCents: Number(row.amount_cents ?? row.amountCents),
    currency: row.currency,
    status: row.status,
    accessTokenHash: row.access_token_hash ?? row.accessTokenHash,
    createdAt: num(row.created_at ?? row.createdAt),
    checkoutSessionId: row.checkout_session_id ?? row.checkoutSessionId ?? null,
    paymentIntentId: row.payment_intent_id ?? row.paymentIntentId ?? null,
    paidAt: num(row.paid_at ?? row.paidAt),
    refundedAt: num(row.refunded_at ?? row.refundedAt),
    lastPaymentFailure: row.last_payment_failure
      ? (typeof row.last_payment_failure === 'string' ? JSON.parse(row.last_payment_failure) : row.last_payment_failure)
      : (row.lastPaymentFailure ?? null),
    email: row.email ?? null,
    emailSentAt: num(row.email_sent_at ?? row.emailSentAt),
    tier: row.tier ?? 'digital',
  };
}

const COLS = `id, answers, amount_cents, currency, status, access_token_hash,
  created_at, checkout_session_id, payment_intent_id, paid_at, refunded_at,
  last_payment_failure, email, email_sent_at, tier`;

export function createSqlStore({ query, dialect = 'sqlite' }) {
  const p = (n) => (dialect === 'postgres' ? `$${n}` : '?');

  const store = {
    async init() {
      await query(`CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        answers TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        currency TEXT NOT NULL,
        status TEXT NOT NULL,
        access_token_hash TEXT NOT NULL,
        created_at BIGINT NOT NULL,
        checkout_session_id TEXT,
        payment_intent_id TEXT,
        paid_at BIGINT,
        refunded_at BIGINT,
        last_payment_failure TEXT,
        email TEXT,
        email_sent_at BIGINT,
        tier TEXT
      )`);
      await query('CREATE INDEX IF NOT EXISTS orders_token ON orders(access_token_hash)');
      await query('CREATE INDEX IF NOT EXISTS orders_pi ON orders(payment_intent_id)');
      await query('CREATE INDEX IF NOT EXISTS orders_session ON orders(checkout_session_id)');
      await query(`CREATE TABLE IF NOT EXISTS processed_events (
        id TEXT PRIMARY KEY,
        processed_at BIGINT NOT NULL
      )`);
      await query(`CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`);
    },

    async createOrder(input) {
      const order = emptyOrder(input);
      await query(
        `INSERT INTO orders (${COLS}) VALUES (${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(p).join(', ')})`,
        [
          order.id, JSON.stringify(order.answers), order.amountCents, order.currency,
          order.status, order.accessTokenHash, order.createdAt, order.checkoutSessionId,
          order.paymentIntentId, order.paidAt, order.refundedAt, null,
          order.email, order.emailSentAt, order.tier,
        ],
      );
      return order;
    },

    async getOrder(orderId) {
      const rows = await query(`SELECT ${COLS} FROM orders WHERE id = ${p(1)}`, [orderId]);
      return orderFromRow(rows[0] ?? null);
    },

    async getOrderByTokenHash(hash) {
      const rows = await query(
        `SELECT ${COLS} FROM orders WHERE access_token_hash = ${p(1)} LIMIT 1`, [hash]);
      return orderFromRow(rows[0] ?? null);
    },

    async getOrderByPaymentIntent(paymentIntentId) {
      if (!paymentIntentId) return null;
      const rows = await query(
        `SELECT ${COLS} FROM orders WHERE payment_intent_id = ${p(1)} LIMIT 1`,
        [paymentIntentId],
      );
      return orderFromRow(rows[0] ?? null);
    },

    async getOrderByCheckoutSession(sessionId) {
      if (!sessionId) return null;
      const rows = await query(
        `SELECT ${COLS} FROM orders WHERE checkout_session_id = ${p(1)} LIMIT 1`,
        [sessionId],
      );
      return orderFromRow(rows[0] ?? null);
    },

    async updateOrder(orderId, patch) {
      const current = await store.getOrder(orderId);
      if (!current) return null;
      const next = { ...current, ...patch };
      await query(
        `UPDATE orders SET answers = ${p(1)}, amount_cents = ${p(2)}, currency = ${p(3)}, status = ${p(4)},
          access_token_hash = ${p(5)}, created_at = ${p(6)}, checkout_session_id = ${p(7)},
          payment_intent_id = ${p(8)}, paid_at = ${p(9)}, refunded_at = ${p(10)},
          last_payment_failure = ${p(11)}, email = ${p(12)}, email_sent_at = ${p(13)}, tier = ${p(14)}
         WHERE id = ${p(15)}`,
        [
          JSON.stringify(next.answers), next.amountCents, next.currency, next.status,
          next.accessTokenHash, next.createdAt, next.checkoutSessionId,
          next.paymentIntentId, next.paidAt, next.refundedAt,
          next.lastPaymentFailure ? JSON.stringify(next.lastPaymentFailure) : null,
          next.email ?? next.answers?.email ?? null, next.emailSentAt ?? null,
          next.tier ?? 'digital',
          orderId,
        ],
      );
      return next;
    },

    async hasProcessedEvent(eventId) {
      const rows = await query(`SELECT id FROM processed_events WHERE id = ${p(1)}`, [eventId]);
      return rows.length > 0;
    },

    async recordProcessedEvent(eventId) {
      const sql = dialect === 'postgres'
        ? 'INSERT INTO processed_events (id, processed_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING'
        : 'INSERT OR IGNORE INTO processed_events (id, processed_at) VALUES (?, ?)';
      await query(sql, [eventId, Date.now()]);
    },

    async getMeta(key) {
      const rows = await query(`SELECT value FROM app_meta WHERE key = ${p(1)}`, [key]);
      return rows[0]?.value ?? null;
    },

    async setMeta(key, value) {
      const sql = dialect === 'postgres'
        ? 'INSERT INTO app_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value'
        : 'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
      await query(sql, [key, value]);
    },
  };

  return store;
}

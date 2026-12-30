CREATE TABLE IF NOT EXISTS orders (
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
);

CREATE INDEX IF NOT EXISTS orders_token ON orders(access_token_hash);
CREATE INDEX IF NOT EXISTS orders_pi ON orders(payment_intent_id);
CREATE INDEX IF NOT EXISTS orders_session ON orders(checkout_session_id);

CREATE TABLE IF NOT EXISTS processed_events (
  id TEXT PRIMARY KEY,
  processed_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

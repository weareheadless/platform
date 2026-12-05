-- One subscription per customer: building and previewing are free, going live needs it.
-- Stripe is the source of truth; this row is its last known state (webhook + checkout return).
CREATE TABLE subscriptions (
  customer_id            TEXT PRIMARY KEY REFERENCES customers(id),
  stripe_customer_id     TEXT NOT NULL UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  status                 TEXT NOT NULL DEFAULT 'none',
  current_period_end     TEXT,
  cancel_at_period_end   INTEGER NOT NULL DEFAULT 0,
  updated_at             TEXT NOT NULL
);

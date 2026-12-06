-- Several sites per account, and a plan per site.
--
-- An account (a customer) may now own more than one site. Two things change:
--
-- 1. A site carries its own display name (the business name the owner typed when they made it),
--    so the switcher can tell one site from another and a deletion can ask for the name back.
--    Existing rows are backfilled with the account's name; a new site stores the owner's words.
ALTER TABLE sites ADD COLUMN name TEXT;
UPDATE sites
   SET name = COALESCE((SELECT c.name FROM customers c WHERE c.id = sites.customer_id), sites.id)
 WHERE name IS NULL;

-- 2. The plan is now per site: an account's several sites each carry their own subscription.
--    The old table was keyed by customer (one plan per account), so it is rebuilt with a
--    surrogate key and a nullable, unique site_id. site_id is nullable because an account may
--    have no site yet (and the account's Stripe customer is recorded here); it is unique because
--    a site has one plan. stripe_customer_id is no longer UNIQUE: the account's sites share the
--    one Stripe customer. Rows are kept as history when a site is deleted.
CREATE TABLE subscriptions_new (
  id                     TEXT PRIMARY KEY,
  site_id                TEXT,
  customer_id            TEXT NOT NULL REFERENCES customers(id),
  stripe_customer_id     TEXT NOT NULL,
  stripe_subscription_id TEXT UNIQUE,
  status                 TEXT NOT NULL DEFAULT 'none',
  current_period_end     TEXT,
  cancel_at_period_end   INTEGER NOT NULL DEFAULT 0,
  updated_at             TEXT NOT NULL
);
-- Each existing row (one per customer) is backfilled to that customer's most recent site.
INSERT INTO subscriptions_new (id, site_id, customer_id, stripe_customer_id, stripe_subscription_id, status, current_period_end, cancel_at_period_end, updated_at)
SELECT lower(hex(randomblob(16))),
       (SELECT s.id FROM sites s WHERE s.customer_id = subscriptions.customer_id ORDER BY s.created_at DESC LIMIT 1),
       customer_id, stripe_customer_id, stripe_subscription_id, status, current_period_end, cancel_at_period_end, updated_at
  FROM subscriptions;
DROP TABLE subscriptions;
ALTER TABLE subscriptions_new RENAME TO subscriptions;
CREATE UNIQUE INDEX subscriptions_site ON subscriptions(site_id);
CREATE INDEX subscriptions_customer ON subscriptions(customer_id);

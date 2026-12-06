-- A domain the owner bought from us (Cloudflare Registrar), charged yearly in Stripe as its
-- own subscription. The domain name is the row's id: Cloudflare allows one registration per
-- domain, so re-delivery of a webhook or a checkout return is naturally idempotent.
-- status: pending -> registering -> registered -> connected; failed when the registration
-- fails after payment (shown to the owner, never retried silently).
CREATE TABLE site_domains_bought (
  domain_name            TEXT PRIMARY KEY,
  site_id                TEXT NOT NULL REFERENCES sites(id),
  customer_id            TEXT NOT NULL REFERENCES customers(id),
  status                 TEXT NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending','registering','registered','connected','failed')),
  stripe_subscription_id TEXT,
  stripe_customer_id     TEXT,
  -- Cloudflare's at-cost first-year price and the owner's price, in cents.
  cost_cents             INTEGER,
  price_cents            INTEGER,
  -- The last Cloudflare workflow state we saw, for the popover's progress line.
  registration_state     TEXT,
  registrant_name        TEXT,
  registrant_email       TEXT,
  -- When the owner accepted the Cloudflare Domain Registration Agreement (required before checkout).
  terms_accepted_at      TEXT,
  -- A human note, e.g. "DNS write skipped in sandbox (no zone)".
  note                   TEXT,
  error                  TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX site_domains_bought_site ON site_domains_bought(site_id);

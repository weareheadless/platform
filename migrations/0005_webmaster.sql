-- The webmaster chat on a hosted site. The conversation is ours; every change it makes is a
-- draft inside the site, shown here as a card with a preview link (cards_json).
CREATE TABLE chat_messages (
  id          TEXT PRIMARY KEY,
  site_id     TEXT NOT NULL REFERENCES sites(id),
  role        TEXT NOT NULL CHECK (role IN ('user','assistant')),
  body        TEXT NOT NULL,
  cards_json  TEXT,
  author      TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX chat_messages_site ON chat_messages(site_id, created_at);

-- Every model call made with our key, metered per customer.
CREATE TABLE model_usage (
  id             TEXT PRIMARY KEY,
  customer_id    TEXT NOT NULL REFERENCES customers(id),
  purpose        TEXT NOT NULL,
  model          TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL,
  output_tokens  INTEGER NOT NULL,
  cost_usd       REAL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX model_usage_customer ON model_usage(customer_id, created_at);

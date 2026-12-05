-- Hosted sites (site/ template). A site is identity and isolation only: its id names its
-- Worker (wh-site-<id>), D1 database and R2 bucket. Its content and history live in the
-- site itself; this row is what the app needs to reach it.
CREATE TABLE sites (
  id           TEXT PRIMARY KEY,
  customer_id  TEXT NOT NULL REFERENCES customers(id),
  url          TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('creating','ready','failed')),
  -- The last step finished while creating, for the progress line; the error when failed.
  step         TEXT,
  error        TEXT,
  release      TEXT,
  database_id  TEXT,
  -- The site's MCP API token, AES-GCM encrypted with SITE_TOKEN_KEY.
  mcp_token    TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX sites_customer ON sites(customer_id);

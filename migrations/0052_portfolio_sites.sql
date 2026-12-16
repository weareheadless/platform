-- The public portfolio declaration served at GET /api/public/portfolio.
--
-- One platform-wide catalogue, not tenant configuration: `visible` decides whether a site
-- appears at all and `package` decides which live widgets its card may show. Package is what
-- the customer bought, never inferred from which platform features happen to be enabled.
-- The endpoint reads measurements from CrawlSEO by domain at request time; no traffic volume
-- or page URL is stored or served here.
CREATE TABLE portfolio_sites (
  key         TEXT PRIMARY KEY,
  customer_id TEXT REFERENCES customers(id),
  name        TEXT NOT NULL,
  domain      TEXT NOT NULL,
  url         TEXT NOT NULL,
  package     TEXT NOT NULL,
  launched_at TEXT,
  visible     INTEGER NOT NULL DEFAULT 0 CHECK (visible IN (0, 1)),
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX portfolio_sites_visible ON portfolio_sites(visible, sort_order, key);

-- Reads from another service, remembered for a minute.
--
-- The platform renders several pages from the same CrawlSEO reads — the feed asks for the
-- board and then one brief per decision, the SEO tab asks again, the workspace asks for the
-- ready count — so a page view was several round trips to another app on every navigation.
-- This table holds the last answer to each read, keyed by the request path, and each read
-- declares how long it may be reused. It is a cache, not a record: deleting a row loses
-- nothing, and a write here is always followed by a real read on the next miss.
CREATE TABLE integration_cache (
  key         TEXT PRIMARY KEY,
  body        TEXT NOT NULL,
  fetched_at  TEXT NOT NULL
);
CREATE INDEX integration_cache_fetched ON integration_cache(fetched_at);

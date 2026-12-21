-- Ingestion evidence retention (docs/INGESTION-API.md §9).
--
-- Accepted revision records, withdrawal events and media provenance are kept for the life of
-- the site and 90 days after site deletion; batch envelopes and per-item result rows for 13
-- months (failed/rejected batches: 90 days). Site deletion removes the site's rows from `sites`,
-- so the deletion time is recorded here for the retention sweep (and lets the internal evidence
-- citation route keep resolving the tenant during the post-deletion window).

CREATE TABLE ingest_site_deletions (
  site_id     TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  deleted_at  TEXT NOT NULL
);

CREATE INDEX ingest_site_deletions_deleted ON ingest_site_deletions(deleted_at);

CREATE INDEX ingest_batches_created ON ingest_batches(created_at);

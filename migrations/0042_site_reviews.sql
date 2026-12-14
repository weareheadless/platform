-- One durable review record per site, owned by the dashboard and frozen once.
--
-- A review names the exact source revision (commit/tree), the exact frozen content bytes and hash,
-- the proposed calls and the live versions they were based on. The dashboard decides which review
-- is current; a superseded review stays readable by id with its immutable content.
CREATE TABLE IF NOT EXISTS site_reviews (
  id               TEXT PRIMARY KEY,
  site_id          TEXT NOT NULL,
  customer_id      TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'ready', -- preparing | ready | publishing | published | failed | superseded
  message          TEXT NOT NULL DEFAULT '',
  proposal_id      TEXT,                         -- code_proposals.id when the review is a code change
  change_id        TEXT,                         -- pending_changes.id when the review holds CMS operations
  source_json      TEXT,                         -- {"identity":"rev-...","base_commit":"...","tree":"..."}
  content_contract TEXT,
  content_digest   TEXT,
  content_text     TEXT,                         -- canonical JSON text; sha256(UTF-8) is content_digest
  calls_json       TEXT NOT NULL DEFAULT '[]',
  bases_json       TEXT NOT NULL DEFAULT '{}',
  preview_url      TEXT,
  author           TEXT,
  error            TEXT,
  created_at       TEXT NOT NULL,
  frozen_at        TEXT,
  finished_at      TEXT,
  superseded_by    TEXT
);

CREATE INDEX IF NOT EXISTS site_reviews_site_created ON site_reviews (site_id, created_at DESC);

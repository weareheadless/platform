-- Step 11 ingestion API (docs/INGESTION-API.md).
--
-- Platform-side state for the generic, versioned, tenant-agnostic ingestion surface under
-- /api/ingest/v1/*. Sources are app-level credentials (one row per source, token stored only
-- as its SHA-256 digest; plaintext lives in the Secrets Store per the registry). Every batch,
-- accepted revision, withdrawal event and media provenance record is dated evidence.
--
-- The receiving site's own EmDash remains the live content store; these tables are the
-- ingestion ledger and evidence index, never a second copy of site content.

CREATE TABLE ingest_sources (
  source               TEXT PRIMARY KEY,
  token_sha256         TEXT NOT NULL UNIQUE,
  allowed_tenants_json TEXT NOT NULL DEFAULT '[]',
  media_allow_hosts_json TEXT NOT NULL DEFAULT '[]',
  scopes_json          TEXT NOT NULL DEFAULT '[]',
  status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE INDEX ingest_sources_token ON ingest_sources(token_sha256);
CREATE INDEX ingest_sources_status ON ingest_sources(status);

CREATE TABLE ingest_batches (
  id              TEXT PRIMARY KEY,
  source          TEXT NOT NULL REFERENCES ingest_sources(source),
  site_id         TEXT NOT NULL,
  customer_id     TEXT NOT NULL,
  mode            TEXT NOT NULL CHECK (mode IN ('replace', 'patch', 'backfill', 'reconcile')),
  body_hash       TEXT NOT NULL,
  body_r2_key     TEXT,
  body_bytes      INTEGER,
  status          TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'partial', 'failed')),
  counts_json     TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  completed_at    TEXT,
  lease_owner     TEXT,
  lease_expires_at TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  UNIQUE (site_id, source, mode, body_hash)
);

CREATE INDEX ingest_batches_site_source ON ingest_batches(site_id, source, created_at DESC);
CREATE INDEX ingest_batches_status ON ingest_batches(status, lease_expires_at);
CREATE INDEX ingest_batches_source_created ON ingest_batches(source, created_at DESC);

CREATE TABLE ingest_batch_items (
  batch_id           TEXT NOT NULL REFERENCES ingest_batches(id) ON DELETE CASCADE,
  item_index         INTEGER NOT NULL,
  external_id        TEXT NOT NULL,
  revision           INTEGER NOT NULL,
  semantic_hash      TEXT,
  content_hash       TEXT,
  outcome            TEXT NOT NULL,
  reason             TEXT,
  written_revision   INTEGER,
  current_revision   INTEGER,
  current_semantic_hash TEXT,
  cms_json           TEXT,
  media_json         TEXT,
  coverage_json      TEXT,
  error              TEXT,
  retry_count        INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  PRIMARY KEY (batch_id, item_index)
);

CREATE INDEX ingest_batch_items_external ON ingest_batch_items(batch_id, external_id);
CREATE INDEX ingest_batch_items_recent ON ingest_batch_items(external_id, created_at DESC);

-- One row per accepted revision of one item, never overwritten. The current state is the row
-- with the highest revision; every earlier row is dated evidence with its payload object.
CREATE TABLE ingest_records (
  site_id                TEXT NOT NULL,
  source                 TEXT NOT NULL,
  external_id            TEXT NOT NULL,
  revision               INTEGER NOT NULL CHECK (revision > 0),
  semantic_hash          TEXT NOT NULL,
  content_hash           TEXT NOT NULL,
  state_json             TEXT NOT NULL,
  cms_json               TEXT,
  observed_at            TEXT NOT NULL,
  accepted_at            TEXT NOT NULL,
  availability           TEXT,
  withdrawn              INTEGER NOT NULL DEFAULT 0,
  withdrawn_at           TEXT,
  replacement_source_id  TEXT,
  payload_r2_key         TEXT,
  PRIMARY KEY (site_id, source, external_id, revision)
);

CREATE INDEX ingest_records_latest ON ingest_records(site_id, source, external_id, revision DESC);
CREATE INDEX ingest_records_availability ON ingest_records(site_id, availability);

-- Withdrawal, restore, accepted revision and overwrite events. `detail_json` records which
-- source-owned fields a later revision overwrote, so evidence says what changed.
CREATE TABLE ingest_events (
  id              TEXT PRIMARY KEY,
  site_id         TEXT NOT NULL,
  source          TEXT NOT NULL,
  external_id     TEXT NOT NULL,
  revision        INTEGER NOT NULL,
  semantic_hash   TEXT NOT NULL,
  content_hash    TEXT NOT NULL,
  event           TEXT NOT NULL CHECK (event IN ('accepted', 'withdrawn', 'restored', 'overwritten')),
  availability    TEXT,
  observed_at     TEXT NOT NULL,
  accepted_at     TEXT NOT NULL,
  payload_r2_key  TEXT,
  detail_json     TEXT
);

CREATE INDEX ingest_events_item ON ingest_events(site_id, source, external_id, accepted_at DESC);

-- Per-site media provenance and dedupe state. Bytes live in the receiving site's own R2
-- bucket / EmDash media library, never in a platform bucket; this row is the dated record
-- (including EN/ES metadata and structured provenance) and the retry/dedupe ledger.
CREATE TABLE ingest_media (
  site_id                TEXT NOT NULL,
  source                 TEXT NOT NULL,
  sha256                 TEXT NOT NULL,
  mime                   TEXT,
  bytes                  INTEGER,
  width                  INTEGER,
  height                 INTEGER,
  filename               TEXT,
  source_page            TEXT,
  captured_at            TEXT,
  captured_at_basis      TEXT,
  usage_provenance_json  TEXT,
  alt_json               TEXT,
  caption_json           TEXT,
  media_id               TEXT,
  storage_key            TEXT,
  status                 TEXT NOT NULL CHECK (status IN ('pending', 'uploaded', 'rejected', 'failed', 'deleted')),
  attempts               INTEGER NOT NULL DEFAULT 0,
  first_seen_at          TEXT NOT NULL,
  last_referenced_at     TEXT,
  last_attempt_at        TEXT,
  next_attempt_at        TEXT,
  last_error             TEXT,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  PRIMARY KEY (site_id, source, sha256)
);

CREATE INDEX ingest_media_status ON ingest_media(site_id, status, next_attempt_at);
CREATE INDEX ingest_media_hash ON ingest_media(site_id, sha256);

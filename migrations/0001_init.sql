-- The registry and the run ledger. Everything the interface shows is a projection of this
-- file plus the lane seeds; no screen keeps its own store.

CREATE TABLE customers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  domain      TEXT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','retired')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- How one customer is known to each outside system. Most systems issue a value that names
-- exactly one customer, which the unique index below enforces. `platform` is the exception in
-- kind, not in code: it says how the customer edits their site, so two Wix customers share it.
CREATE TABLE bindings (
  customer_id TEXT NOT NULL REFERENCES customers(id),
  system      TEXT NOT NULL CHECK (system IN (
                'crawlseo_project','crawlseo_site','editorial_tenant','cicero_brand',
                'site_agent_tenant','hubspot_portal','wix_site','platform')),
  value       TEXT NOT NULL,
  note        TEXT,
  PRIMARY KEY (customer_id, system, value)
);
CREATE UNIQUE INDEX bindings_issued_value ON bindings(system, value) WHERE system != 'platform';
CREATE INDEX bindings_customer ON bindings(customer_id);

-- Lanes are shell configuration: the same four for every customer, never a row per tenant.
CREATE TABLE lanes (
  id            TEXT PRIMARY KEY CHECK (id IN ('website','social','articles','newsletter')),
  name          TEXT NOT NULL,
  description   TEXT NOT NULL,
  stale_after_h INTEGER NOT NULL
);

CREATE TABLE lane_configs (
  customer_id          TEXT NOT NULL REFERENCES customers(id),
  lane_id              TEXT NOT NULL REFERENCES lanes(id),
  enabled              INTEGER NOT NULL DEFAULT 1,
  schedule_text        TEXT,
  schedule_controlled  INTEGER NOT NULL DEFAULT 0,
  adapter              TEXT,
  instruction_revision INTEGER,
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (customer_id, lane_id)
);

-- Phase 2 writes this; phase 1 creates it empty so the shape is fixed.
CREATE TABLE instruction_revisions (
  customer_id TEXT NOT NULL REFERENCES customers(id),
  lane_id     TEXT NOT NULL REFERENCES lanes(id),
  revision    INTEGER NOT NULL,
  body        TEXT NOT NULL,
  author      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (customer_id, lane_id, revision)
);

CREATE TABLE runs (
  id            TEXT PRIMARY KEY,
  customer_id   TEXT REFERENCES customers(id),
  customer_key  TEXT NOT NULL,
  lane_id       TEXT NOT NULL REFERENCES lanes(id),
  stage         TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN (
                  'running','succeeded','failed','skipped','waiting_human','stalled','unknown')),
  started_at    TEXT,
  finished_at   TEXT,
  trigger       TEXT NOT NULL DEFAULT 'unknown' CHECK (trigger IN ('schedule','manual','unknown')),
  summary       TEXT,
  error_code    TEXT,
  error_detail  TEXT,
  cost_micros   INTEGER,
  source        TEXT NOT NULL,
  source_ref    TEXT NOT NULL,
  raw           TEXT,
  observed_at   TEXT NOT NULL,
  UNIQUE (source, source_ref)
);
CREATE INDEX runs_customer_lane ON runs(customer_id, lane_id, started_at DESC);
CREATE INDEX runs_status ON runs(status, started_at DESC);

CREATE TABLE run_artifacts (
  run_id        TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  -- sha256 of kind:url:externalId, computed by the Worker: SQLite cannot key on NULLs.
  artifact_key  TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('url','post','draft','render','report')),
  label         TEXT,
  url           TEXT,
  external_id   TEXT,
  live_status   INTEGER,
  live_location TEXT,
  checked_at    TEXT,
  PRIMARY KEY (run_id, artifact_key)
);

CREATE TABLE login_attempts (
  ip           TEXT NOT NULL,
  window_start TEXT NOT NULL,
  count        INTEGER NOT NULL,
  PRIMARY KEY (ip, window_start)
);

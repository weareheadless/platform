-- Step 4b: tenant provisioning record and the sealed CrawlSEO project credential.
--
-- One row per (customer, step). `step` is `crawlseo_project`, `crawlseo_site:<dashboard site id>`,
-- `google:<dashboard site id>` (owner-driven) or later `workspace`. The sweep retries `pending`
-- and `failed` rows with backoff; `blocked` is a refusal a retry cannot fix; `done` is final.
CREATE TABLE tenant_provisioning (
  customer_id     TEXT NOT NULL REFERENCES customers(id),
  step            TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('pending','running','done','failed','blocked')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  detail          TEXT,
  next_attempt_at TEXT,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (customer_id, step)
);

CREATE INDEX tenant_provisioning_due ON tenant_provisioning(state, next_attempt_at);

-- The project credential is a tenant secret: sealed with the site-token key (same seal/open as
-- sites.mcp_token and site_connections.secret_sealed). `token_sealed` is what is read and written
-- now; `token` remains only to let the reseal ops route move pre-existing plaintext rows across
-- (`POST /api/ops/reseal-site-secrets`, dry-run by default), which nulls it. It is dropped by a
-- follow-up migration once that report shows no legacy rows.
CREATE TABLE project_credentials_new (
  project_id   TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  token_sealed TEXT,
  scopes_json  TEXT NOT NULL,
  issued_at    TEXT NOT NULL,
  note         TEXT,
  token        TEXT
);

INSERT INTO project_credentials_new (project_id, workspace_id, scopes_json, issued_at, note, token)
SELECT project_id, workspace_id, scopes_json, issued_at, note, token FROM project_credentials;

DROP TABLE project_credentials;
ALTER TABLE project_credentials_new RENAME TO project_credentials;

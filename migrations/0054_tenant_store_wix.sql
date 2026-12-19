-- Step 4c: tenant store additions for the workspace and Wix connector.
--
-- `site_connections.config_json` holds the non-secret identifiers a Wix site's app needs (the
-- public key, instance id, form ids, cloud provider, CMS source, page switch). The secret stays
-- in `secret_sealed` only; `sites.external_ref` holds the Wix site id.
ALTER TABLE site_connections ADD COLUMN config_json TEXT;

-- The owner->workspace bearer is a tenant credential, so it is sealed like project_credentials.
-- `token_sealed` is what new writes use; `token` becomes nullable and remains only for legacy
-- plaintext rows until `POST /api/ops/reseal-site-secrets?apply=1` has moved them across and
-- nulled it. `workspace_id` is the coordinator's workspace handle (the Durable Object suffix):
-- new rows default to the site id, and existing rows are backfilled with it, but an existing
-- workspace keeps its own id through the ops route (e.g. Susi's `susimacdonald`). SQLite cannot
-- make a NOT NULL column nullable in place, so the small table is rebuilt once preserving every
-- existing row.
CREATE TABLE site_agents_new (
  site_id         TEXT PRIMARY KEY,
  workspace_id    TEXT,
  base_url        TEXT NOT NULL,
  token           TEXT,
  token_sealed    TEXT,
  conversation_id INTEGER,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
INSERT INTO site_agents_new (site_id, workspace_id, base_url, token, conversation_id, created_at, updated_at)
SELECT site_id, site_id, base_url, token, conversation_id, created_at, updated_at FROM site_agents;
DROP TABLE site_agents;
ALTER TABLE site_agents_new RENAME TO site_agents;

-- Step 4c: the Wix CLI session as a sealed tenant credential, and the one-time publish grant.
--
-- The CLI session is account-wide (the Wix user's OAuth refresh token and short userInfo), so it
-- belongs to the tenant (customer), not to one site row. Only the refresh token and userInfo are
-- stored: access tokens are minted by the dashboard and never persisted here. The secret is
-- sealed with SITE_TOKEN_KEY like every other tenant credential.
CREATE TABLE tenant_credentials (
  customer_id    TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  provider       TEXT NOT NULL,
  kind           TEXT NOT NULL,
  ref            TEXT NOT NULL DEFAULT '',
  config_json    TEXT,
  secret_sealed  TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','revoked')),
  connected_by   TEXT,
  verified_at    TEXT,
  last_error     TEXT,
  last_error_at  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (customer_id, provider, kind)
);

-- One owner press = one grant for one tenant and one commit, valid for at most ten minutes and
-- single use. The dashboard records the press here; the sandbox stores the grant it was handed
-- and the gateway gates manage.wix.com, the S3 upload host and git push on it.
CREATE TABLE publish_grants (
  id             TEXT PRIMARY KEY,
  customer_id    TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  site_id        TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  proposal_id    TEXT,
  review_id      TEXT,
  release_id     TEXT,
  commit_sha     TEXT NOT NULL,
  dry_run        INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL CHECK (status IN ('issued','consumed','succeeded','failed','expired')),
  expires_at     TEXT NOT NULL,
  consumed_at    TEXT,
  created_by     TEXT,
  created_at     TEXT NOT NULL,
  result_state   TEXT,
  result_detail  TEXT,
  result_url     TEXT,
  result_commit  TEXT,
  finished_at    TEXT
);
CREATE INDEX publish_grants_site ON publish_grants(site_id, created_at DESC);
CREATE INDEX publish_grants_release ON publish_grants(release_id);

-- The published URL the dashboard records beside the commit and time of a container publish.
ALTER TABLE site_releases ADD COLUMN published_url TEXT;

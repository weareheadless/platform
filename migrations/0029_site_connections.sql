-- A site is not always one of ours.
--
-- `provider` names the connector that serves the row: 'emdash' is a site this platform
-- provisioned (site API + MCP tools + snapshots), 'wix' is a site that already exists on Wix
-- Headless and is reached through Wix's own APIs. Everything else keys on the site row
-- (subscriptions, chat, idea runs, publishes, snapshots), so a second provider adds a switch,
-- not a second site.
ALTER TABLE sites ADD COLUMN provider TEXT NOT NULL DEFAULT 'emdash';
-- The provider's own id for the site (a Wix metaSiteId), for the calls that need a header.
ALTER TABLE sites ADD COLUMN external_ref TEXT;

-- One connection per site: the credential, sealed the same way sites.mcp_token is.
-- A headless Wix project is its own OAuth client, so the credential is per project, never
-- platform-wide: connecting a second customer means a second row, revocable on its own.
CREATE TABLE site_connections (
  site_id       TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  provider      TEXT NOT NULL,
  -- 'headless-client' (client id + secret) or 'api-key' (site-restricted key).
  credential    TEXT NOT NULL,
  -- AES-GCM with SITE_TOKEN_KEY, as sites.mcp_token is.
  secret_sealed TEXT NOT NULL,
  -- The provider's site id, kept here as well so a blocked connection still knows its target.
  site_ref      TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending','active','blocked','revoked')),
  connected_by  TEXT,
  connected_at  TEXT NOT NULL,
  verified_at   TEXT,
  last_error    TEXT,
  last_error_at TEXT
);

-- The undo ledger for providers that have no site revisions of their own. Every write a
-- connector makes is recorded with the value it replaced, so it can be reversed; a provider
-- with native snapshots (emdash) does not need this table and leaves it empty.
CREATE TABLE site_writes (
  id           TEXT PRIMARY KEY,
  site_id      TEXT NOT NULL REFERENCES sites(id),
  connector    TEXT NOT NULL,
  kind         TEXT NOT NULL,
  target       TEXT NOT NULL,
  before_json  TEXT,
  after_json   TEXT,
  published    INTEGER NOT NULL DEFAULT 0,
  author       TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX site_writes_site ON site_writes(site_id, created_at DESC);

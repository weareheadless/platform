-- Shared Unsplash photo catalogue, its query cache, and the download notifications Unsplash's
-- API guidelines require.
--
-- One catalogue for the whole platform: every tenant's photo search reads and writes the same
-- rows, so a photo is fetched from Unsplash once and a repeated query costs no API call. Only
-- the address Unsplash returned (photo.urls) is stored and hotlinked; no image file is ever
-- copied into our storage.
CREATE TABLE photo_catalog (
  id                    TEXT PRIMARY KEY,   -- Unsplash photo id
  raw                   TEXT NOT NULL,      -- photo.urls.raw: the hotlink base, never a copy
  width                 INTEGER,
  height                INTEGER,
  color                 TEXT,               -- dominant colour, for a placeholder
  blur_hash             TEXT,
  description           TEXT,               -- what the photo shows, in Unsplash's words
  alt                   TEXT,
  tags                  TEXT,               -- JSON array of strings
  photographer          TEXT,
  photographer_username TEXT,
  photographer_url      TEXT,               -- the photographer's Unsplash profile
  download_location     TEXT,               -- photo.links.download_location
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- The result of one search, in the API's order. A query is fresh for 30 days (PHOTO_QUERY_TTL_DAYS
-- in apps/web/src/lib/photos.ts); after that it is searched again and replaced.
CREATE TABLE photo_queries (
  query       TEXT NOT NULL,   -- normalized: lowercased, collapsed whitespace (normalizePhotoQuery)
  orientation TEXT NOT NULL,
  photo_ids   TEXT NOT NULL,   -- JSON array of photo_catalog ids, in the API's order
  fetched_at  TEXT NOT NULL,
  PRIMARY KEY (query, orientation)
);

-- The download notifications Unsplash requires when a photo is placed on a site: at most one
-- request per (site, photo), best effort, retried on a later run if it fails (a 403 leaves it
-- queued). `download_location` is stored so a flush needs no other lookup.
CREATE TABLE photo_downloads (
  id                TEXT PRIMARY KEY,
  site_id           TEXT NOT NULL,
  photo_id          TEXT NOT NULL,
  download_location TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('queued','sent')),
  attempts          INTEGER NOT NULL DEFAULT 0,
  error             TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (site_id, photo_id)
);
CREATE INDEX photo_downloads_status ON photo_downloads(status, updated_at);

-- An approved social idea nobody made within editorial's window becomes `expired` there: kept,
-- no longer offered, restorable by a person. The item mirrors that state, so the CHECK learns
-- one value. SQLite cannot alter a CHECK, so the table is rebuilt with the same columns,
-- the same rows and the same indexes.
CREATE TABLE items_new (
  id            TEXT PRIMARY KEY,
  customer_id   TEXT REFERENCES customers(id),
  customer_key  TEXT NOT NULL,
  lane_id       TEXT NOT NULL REFERENCES lanes(id),
  kind          TEXT NOT NULL CHECK (kind IN ('social_post','article','newsletter','page_change')),
  state         TEXT NOT NULL CHECK (state IN ('published','ready','approved','in_progress','needs_you','failed','unsent','expired')),
  title         TEXT,
  body          TEXT,
  media_url     TEXT,
  media_kind    TEXT,
  link_url      TEXT,
  link_status   INTEGER,
  link_location TEXT,
  action_url    TEXT,
  reason        TEXT,
  channel       TEXT,
  locale        TEXT,
  happened_at   TEXT,
  notes         TEXT NOT NULL DEFAULT '[]',
  source        TEXT NOT NULL,
  source_ref    TEXT NOT NULL,
  observed_at   TEXT NOT NULL,
  content_hash  TEXT,
  content_revision INTEGER,
  content_publish INTEGER,
  external_id   TEXT,
  external_updated_at TEXT,
  group_key     TEXT,
  preview_text  TEXT,
  published_at  TEXT,
  UNIQUE (source, source_ref)
);

INSERT INTO items_new (id, customer_id, customer_key, lane_id, kind, state, title, body, media_url,
  media_kind, link_url, link_status, link_location, action_url, reason, channel, locale, happened_at,
  notes, source, source_ref, observed_at, content_hash, content_revision, content_publish,
  external_id, external_updated_at, group_key, preview_text, published_at)
SELECT id, customer_id, customer_key, lane_id, kind, state, title, body, media_url,
  media_kind, link_url, link_status, link_location, action_url, reason, channel, locale, happened_at,
  notes, source, source_ref, observed_at, content_hash, content_revision, content_publish,
  external_id, external_updated_at, group_key, preview_text, published_at
FROM items;

DROP TABLE items;
ALTER TABLE items_new RENAME TO items;

CREATE INDEX items_customer_state ON items(customer_id, state, happened_at DESC);
CREATE INDEX items_state ON items(state, happened_at DESC);
CREATE INDEX items_group ON items(customer_id, group_key);

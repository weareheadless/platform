-- What the lanes made: posts, articles, newsletters, page changes. Runs say a lane worked;
-- items say what came out of it. See packages/contracts/src/content.ts for the states.
CREATE TABLE items (
  id            TEXT PRIMARY KEY,
  customer_id   TEXT REFERENCES customers(id),
  customer_key  TEXT NOT NULL,
  lane_id       TEXT NOT NULL REFERENCES lanes(id),
  kind          TEXT NOT NULL CHECK (kind IN ('social_post','article','newsletter','page_change')),
  state         TEXT NOT NULL CHECK (state IN ('published','ready','approved','in_progress','needs_you','failed','unsent')),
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
  UNIQUE (source, source_ref)
);
CREATE INDEX items_customer_state ON items(customer_id, state, happened_at DESC);
CREATE INDEX items_state ON items(state, happened_at DESC);

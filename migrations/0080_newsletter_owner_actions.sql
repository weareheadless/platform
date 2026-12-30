-- The owner's one durable pick for a week's newsletter options.
--
-- HubSpot drafts are made on the VPS composer; the owner picks one in the dashboard and the
-- collector pulls that command, puts the subscriber list the last sends used on the chosen
-- draft, archives the other one, and reads both back. One row is one press on the exact drafts
-- the owner saw (chosen draft id plus its updated-at, and the other draft's id plus updated-at);
-- a double press or retried pull finds the same row and never repeats the external effect.
-- Sending is never done here: a person presses Send in HubSpot. Published is only ever a state a
-- collector readback reports.

ALTER TABLE items ADD COLUMN external_id TEXT;
ALTER TABLE items ADD COLUMN external_updated_at TEXT;
ALTER TABLE items ADD COLUMN group_key TEXT;
ALTER TABLE items ADD COLUMN preview_text TEXT;
ALTER TABLE items ADD COLUMN published_at TEXT;
CREATE INDEX items_group ON items(customer_id, group_key);

CREATE TABLE newsletter_actions (
  id                            TEXT PRIMARY KEY,
  customer_id                   TEXT NOT NULL REFERENCES customers(id),
  site_id                       TEXT NOT NULL,
  item_id                       TEXT NOT NULL,
  group_key                     TEXT NOT NULL,
  action                        TEXT NOT NULL CHECK (action IN ('pick')),
  portal                        TEXT NOT NULL DEFAULT '',
  chosen_external_id            TEXT NOT NULL,
  chosen_expected_updated_at    TEXT NOT NULL,
  other_item_id                 TEXT NOT NULL,
  other_external_id             TEXT NOT NULL,
  other_expected_updated_at     TEXT NOT NULL,
  actor                         TEXT NOT NULL,
  status                        TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'succeeded', 'failed', 'uncertain')),
  result_code                   TEXT,
  result_detail                 TEXT,
  result_state                  TEXT,
  result_updated_at             TEXT,
  applied_list_id               TEXT,
  other_archived_at             TEXT,
  created_at                    TEXT NOT NULL,
  updated_at                    TEXT NOT NULL,
  finished_at                   TEXT
);
CREATE INDEX newsletter_actions_customer ON newsletter_actions(customer_id, created_at DESC);
CREATE INDEX newsletter_actions_group ON newsletter_actions(customer_id, group_key, created_at DESC);
CREATE INDEX newsletter_actions_status ON newsletter_actions(status, updated_at);

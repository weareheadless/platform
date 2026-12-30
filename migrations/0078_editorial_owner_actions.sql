-- Owner actions on content the Editorial gate held or is waiting to approve.
--
-- One row is one owner press: the command id is stable for the action on the exact item
-- revision shown, so a double click or a retried request finds the existing row and never
-- repeats the external effect. An uncertain call stays uncertain until a readback settles it;
-- it is never replayed. Approval is the platform's own record, bound to the artifact hash the
-- owner saw, and does not mark anything as published.
ALTER TABLE items ADD COLUMN content_hash TEXT;
ALTER TABLE items ADD COLUMN content_revision INTEGER;

CREATE TABLE editorial_actions (
  id                TEXT PRIMARY KEY,
  customer_id       TEXT NOT NULL REFERENCES customers(id),
  site_id           TEXT NOT NULL,
  item_id           TEXT NOT NULL,
  action            TEXT NOT NULL CHECK (action IN ('retry', 'cancel', 'approve')),
  tenant            TEXT NOT NULL,
  post_id           TEXT NOT NULL,
  expected_hash     TEXT,
  expected_revision INTEGER,
  locale            TEXT NOT NULL DEFAULT '',
  reason            TEXT,
  actor             TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('sending', 'succeeded', 'failed', 'uncertain')),
  result_code       TEXT,
  result_detail     TEXT,
  result_state      TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  finished_at       TEXT
);
CREATE INDEX editorial_actions_customer ON editorial_actions(customer_id, created_at DESC);
CREATE INDEX editorial_actions_post ON editorial_actions(post_id, created_at DESC);

CREATE TABLE editorial_approvals (
  id                TEXT PRIMARY KEY,
  action_id         TEXT NOT NULL,
  customer_id       TEXT NOT NULL,
  site_id           TEXT NOT NULL,
  tenant            TEXT NOT NULL,
  post_id           TEXT NOT NULL,
  artifact_hash     TEXT NOT NULL,
  artifact_revision INTEGER,
  locale            TEXT NOT NULL DEFAULT '',
  actor             TEXT NOT NULL,
  approved_at       TEXT NOT NULL,
  UNIQUE (tenant, post_id, locale, artifact_hash)
);
CREATE INDEX editorial_approvals_customer ON editorial_approvals(customer_id, approved_at DESC);
CREATE INDEX editorial_approvals_post ON editorial_approvals(post_id, approved_at DESC);

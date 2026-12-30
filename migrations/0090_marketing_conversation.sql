-- The business itself identifies the thread. A website labels a message within it.
CREATE TABLE marketing_messages (
  sequence INTEGER PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('owner', 'team')),
  actor_id TEXT NOT NULL,
  site_id TEXT,
  body TEXT NOT NULL,
  reply_to TEXT,
  question_revision INTEGER,
  question_fact_id TEXT,
  question_base_revision INTEGER,
  recorded_at TEXT NOT NULL,
  UNIQUE (customer_id, id),
  FOREIGN KEY (customer_id, reply_to) REFERENCES marketing_messages(customer_id, id),
  CHECK ((question_revision IS NULL AND question_fact_id IS NULL AND question_base_revision IS NULL)
    OR (question_revision IS NOT NULL AND question_fact_id IS NOT NULL AND question_base_revision IS NOT NULL
      AND author = 'team' AND reply_to IS NULL))
);

CREATE INDEX marketing_messages_thread ON marketing_messages(customer_id, sequence);
-- Owners can declare knowledge before there is a plan. Preserve the existing fact ledger and
-- revisions while making the business, rather than the optional plan, own both records.
CREATE TABLE marketing_facts_business (
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  question_id TEXT,
  question_revision INTEGER,
  value TEXT,
  last_event TEXT,
  PRIMARY KEY (customer_id, site_id, fact_id)
);
INSERT INTO marketing_facts_business SELECT * FROM marketing_facts;
DROP TABLE marketing_facts;
ALTER TABLE marketing_facts_business RENAME TO marketing_facts;

-- The accepted event is a durable projection handoff; acknowledgement is independent of acceptance.
CREATE TABLE marketing_fact_events_business (
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  retry_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fact_revision INTEGER NOT NULL,
  context_revision INTEGER NOT NULL,
  accepted INTEGER NOT NULL CHECK (accepted IN (0, 1)),
  projected_revision INTEGER,
  PRIMARY KEY (customer_id, retry_id)
);
INSERT INTO marketing_fact_events_business SELECT *, NULL FROM marketing_fact_events;
DROP TABLE marketing_fact_events;
ALTER TABLE marketing_fact_events_business RENAME TO marketing_fact_events;
CREATE INDEX marketing_fact_context ON marketing_fact_events(customer_id, context_revision) WHERE accepted = 1;

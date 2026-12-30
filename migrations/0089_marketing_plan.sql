CREATE TABLE marketing_plans (
  customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  context_revision INTEGER NOT NULL CHECK (context_revision >= 0),
  story_revision INTEGER NOT NULL CHECK (story_revision >= 0),
  plan_revision INTEGER NOT NULL CHECK (plan_revision >= 0)
);

-- The immutable decision is also the durable notification. Only an exact peer acknowledgement
-- should set acknowledged_at; replay always reads the original decision.
CREATE TABLE marketing_decisions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES marketing_plans(customer_id) ON DELETE CASCADE,
  site_id TEXT NOT NULL,
  retry_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  command_json TEXT NOT NULL,
  native_project TEXT NOT NULL,
  native_site TEXT NOT NULL,
  plan_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  acknowledged_at TEXT,
  UNIQUE (customer_id, retry_id),
  UNIQUE (customer_id, plan_revision)
);

CREATE TABLE marketing_job_intents (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES marketing_plans(customer_id) ON DELETE CASCADE,
  decision_id TEXT NOT NULL REFERENCES marketing_decisions(id) ON DELETE CASCADE,
  authority_id TEXT NOT NULL,
  source_slot TEXT NOT NULL,
  source_json TEXT NOT NULL,
  context_revision INTEGER NOT NULL,
  story_revision INTEGER NOT NULL,
  definition_revision INTEGER NOT NULL DEFAULT 1,
  operation_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'prepared', 'sending', 'verified')),
  artifact_revision TEXT,
  delivery_authority_id TEXT,
  attempt_id TEXT,
  receipt_json TEXT,
  UNIQUE (customer_id, source_slot)
);

CREATE TABLE marketing_observations (
  operation_id TEXT NOT NULL REFERENCES marketing_job_intents(operation_id) ON DELETE CASCADE,
  window_id TEXT NOT NULL,
  observation_json TEXT NOT NULL,
  PRIMARY KEY (operation_id, window_id)
);

CREATE TABLE marketing_facts (
  customer_id TEXT NOT NULL REFERENCES marketing_plans(customer_id) ON DELETE CASCADE,
  site_id TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  question_id TEXT,
  question_revision INTEGER,
  value TEXT,
  last_event TEXT,
  PRIMARY KEY (customer_id, site_id, fact_id)
);

CREATE TABLE marketing_fact_events (
  customer_id TEXT NOT NULL REFERENCES marketing_plans(customer_id) ON DELETE CASCADE,
  retry_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fact_revision INTEGER NOT NULL,
  context_revision INTEGER NOT NULL,
  accepted INTEGER NOT NULL CHECK (accepted IN (0, 1)),
  PRIMARY KEY (customer_id, retry_id)
);

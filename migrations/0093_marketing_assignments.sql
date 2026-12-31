-- Durable link from one exact accepted plan task to one existing WAH preparation Job occurrence.
--
-- Nothing reads or writes this table from a live route or producer yet (#43). A link is the
-- explicit correspondence the cutover requires: the accepted task (funnel task id and action
-- revision, in its native business/project/site scope), the plan and context it was accepted
-- against, the owner designation that authorised the link, the exact Job occurrence it names
-- (job, frozen definition revision, occurrence key, run), and the external commission identity
-- when one exists. It is never inferred from a subject, a title or a URL.
--
-- Links are immutable. A newer action revision is a new link; a replaced task is not rewritten.
CREATE TABLE marketing_assignment_links (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL,
  retry_id TEXT NOT NULL,
  -- The command as received, so a replay with different content is a conflict, never a rewrite.
  command_json TEXT NOT NULL,
  -- The accepted task, in the scope its own system issued.
  native_business TEXT NOT NULL,
  native_project TEXT NOT NULL,
  native_site TEXT NOT NULL,
  funnel_task_id TEXT NOT NULL,
  action_revision INTEGER NOT NULL CHECK (action_revision >= 0),
  plan_revision INTEGER NOT NULL CHECK (plan_revision >= 0),
  context_revision INTEGER NOT NULL CHECK (context_revision >= 0),
  -- Who linked it, and under which exact grant.
  designation_id TEXT NOT NULL REFERENCES marketing_owner_designations(id),
  actor_id TEXT NOT NULL,
  -- The existing Job occurrence, as content_job_runs claimed it.
  job_id TEXT NOT NULL REFERENCES content_jobs(id),
  definition_revision INTEGER NOT NULL,
  occurrence_key TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES content_job_runs(id),
  -- The external commission (or delivery) identity the accepted task carries, when it has one.
  commission_system TEXT,
  commission_id TEXT,
  linked_at TEXT NOT NULL,
  CHECK ((commission_system IS NULL) = (commission_id IS NULL)),
  UNIQUE (customer_id, retry_id),
  -- One accepted action revision has one Job occurrence, and one occurrence serves one task.
  UNIQUE (customer_id, funnel_task_id, action_revision),
  UNIQUE (job_id, definition_revision, occurrence_key),
  UNIQUE (run_id)
);

-- One external commission is linked once, across every business.
CREATE UNIQUE INDEX marketing_assignment_commission
  ON marketing_assignment_links(commission_system, commission_id) WHERE commission_id IS NOT NULL;

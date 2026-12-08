-- The autopilot's second look. After the webmaster says a change is done, the autopilot reads the
-- site and checks the result, and corrects it once if it is wrong. The outcome lives on the
-- decision it belongs to, so the idea page and the dashboard can say what actually happened:
--   implemented  published, not checked yet
--   verified     checked: the change is there and says only what the business can back up
--   corrected    it was wrong, a correction was sent, and the result is right now
--   unresolved   it is wrong and the correction did not fix it; the owner is told in the chat
-- `verification` is the check's own sentence, `corrections` how many correction turns were sent.
ALTER TABLE idea_runs ADD COLUMN status TEXT;
ALTER TABLE idea_runs ADD COLUMN verification TEXT;
ALTER TABLE idea_runs ADD COLUMN corrections INTEGER NOT NULL DEFAULT 0;

-- One row per step of an action, in order: the message that was sent, what the check found, the
-- correction, the settled result. The dashboard reads them as the action's story — why it was
-- chosen, what was written, what went wrong, and what was done about it.
CREATE TABLE autopilot_steps (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  site_id     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('sent','checked','corrected','settled')),
  verdict     TEXT,
  detail      TEXT NOT NULL,
  instruction TEXT,
  message_id  TEXT,
  model       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX autopilot_steps_run ON autopilot_steps(run_id, created_at);
CREATE INDEX autopilot_steps_customer ON autopilot_steps(customer_id, created_at DESC);

CREATE TABLE site_uptime (
  site_id     TEXT PRIMARY KEY,
  url         TEXT NOT NULL,
  checked_at  TEXT NOT NULL,
  status      INTEGER, -- HTTP status (null when unreachable).
  error       TEXT, -- Null when up.
  failures    INTEGER NOT NULL DEFAULT 0, -- Consecutive failed checks.
  down_since  TEXT -- First failed check of the current run (null when up).
);

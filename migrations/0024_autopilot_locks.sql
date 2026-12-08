-- One autopilot lane at a time per customer.
--
-- The timer, the button on the dashboard and a double click are different requests; without a
-- row to claim, two of them would run a webmaster turn on the same site at once. The row is
-- removed when the run ends, and a row older than the longest a lane can run is taken over
-- rather than trusted (a request that died leaves its row behind).
CREATE TABLE autopilot_locks (
  customer_id TEXT PRIMARY KEY,
  locked_at   TEXT NOT NULL
);

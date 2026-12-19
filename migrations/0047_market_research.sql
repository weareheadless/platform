-- One shared weekly market-research run per customer.
--
-- The scheduled sweep admits each customer once per ISO week (Monday 00:00 UTC) and records the
-- evidence provider's run against that week. A row is written before the provider is called, so
-- a lost response is recovered by replaying the same idempotency key rather than starting a
-- second paid run. Customers without a business profile or a market are recorded as skipped for
-- the week instead of being retried on every tick.
CREATE TABLE market_research (
  customer_id    TEXT NOT NULL REFERENCES customers(id),
  -- ISO week of the Monday 00:00 UTC, e.g. 2026-W51.
  week_key       TEXT NOT NULL,
  evidence_run_id TEXT,
  status         TEXT NOT NULL CHECK (status IN ('requested', 'running', 'completed', 'completed_with_gaps', 'failed', 'skipped')),
  reason         TEXT,
  requested_at   TEXT NOT NULL,
  checked_at     TEXT NOT NULL,
  finished_at    TEXT,
  PRIMARY KEY (customer_id, week_key)
);

-- The poll sweep reads active rows whose last check is old enough to look again.
CREATE INDEX market_research_poll ON market_research(status, checked_at);

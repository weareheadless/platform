-- The daily reconciler's quarantine (apps/web/src/lib/reconciler.ts). One row per resource that
-- carries the platform's naming but has no live owner (site or customer row): recorded when first
-- seen, deleted through the service's API once it has stayed orphaned for 7 days, and the result
-- kept. The row is cleared when its owner reappears. The row (service 'reconciler', name
-- 'last-run') holds the last run's one-line summary, shown on the monitoring page.
CREATE TABLE reconcile_quarantine (
  service    TEXT NOT NULL,
  name       TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  deleted_at TEXT,
  result     TEXT,
  PRIMARY KEY (service, name)
);

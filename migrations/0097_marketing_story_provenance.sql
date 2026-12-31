-- A human confirmation is independent of the Settings profile and knowledge document versions.
-- Keep the exact approved story and source identifiers even if Settings or the site changes.
CREATE TABLE marketing_story_provenance (
  customer_id TEXT NOT NULL REFERENCES marketing_plans(customer_id) ON DELETE CASCADE,
  story_revision INTEGER NOT NULL CHECK (story_revision >= 1),
  context_revision INTEGER NOT NULL CHECK (context_revision >= 0),
  confirmed_site_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  profile_site_id TEXT CHECK (profile_site_id IS NULL OR profile_site_id = confirmed_site_id),
  profile_revision INTEGER NOT NULL CHECK (profile_revision >= 1),
  story_json TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  designation_id TEXT NOT NULL,
  designated_at TEXT NOT NULL,
  retry_id TEXT NOT NULL,
  confirmed_at TEXT NOT NULL,
  PRIMARY KEY (customer_id, story_revision),
  UNIQUE (customer_id, retry_id)
);

CREATE TRIGGER marketing_story_provenance_no_update
BEFORE UPDATE ON marketing_story_provenance
BEGIN
  SELECT RAISE(ABORT, 'Marketing story provenance is immutable');
END;

-- Keep the parent cascade for business removal, while preventing independent erasure
-- and SQLite INSERT OR REPLACE (which can bypass delete triggers).
CREATE TRIGGER marketing_story_provenance_no_delete
BEFORE DELETE ON marketing_story_provenance
WHEN EXISTS (SELECT 1 FROM marketing_plans WHERE customer_id = OLD.customer_id)
BEGIN
  SELECT RAISE(ABORT, 'Marketing story provenance is immutable');
END;

CREATE TRIGGER marketing_story_provenance_no_replace
BEFORE INSERT ON marketing_story_provenance
WHEN EXISTS (SELECT 1 FROM marketing_story_provenance WHERE customer_id = NEW.customer_id
  AND (story_revision = NEW.story_revision OR retry_id = NEW.retry_id))
BEGIN
  SELECT RAISE(ABORT, 'Marketing story provenance is immutable');
END;

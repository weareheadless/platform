-- The profile revision a skipped market-research row was evaluated against. A later profile edit
-- (a newer updated_at or a different revision) makes the current week's skipped row eligible
-- again; without the stored revision a revision-only change could not be told from the state
-- that was already skipped.
ALTER TABLE market_research ADD COLUMN profile_revision INTEGER;

-- The creative direction chosen for the site (a design's directions/<kind>.md): the business
-- kind the AI recognised, which the writers and the look follow. NULL = the design's recipe alone.
ALTER TABLE sites ADD COLUMN direction TEXT;

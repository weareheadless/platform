-- A held idea is one the autopilot could not decide without a fact only the owner has.
-- The question it asked is kept beside the decision, so the idea page can show what it waits on
-- and the lane can tell "waiting for an answer" from "already answered".
ALTER TABLE idea_runs ADD COLUMN question TEXT;

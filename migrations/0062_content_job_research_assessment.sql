-- Platform-owned research-assessment metadata on the existing content-job run ledger.
--
-- Three dedicated nullable JSON columns:
--   * research_assessment_intent_json: immutable trusted assessment intent, written in the same
--     INSERT as the manual assessment run;
--   * research_assessment_dispatch_json: write-once metadata pinning the actual begin dispatch
--     (owner, attempt, lease expiry), separate from initial admission;
--   * research_assessment_result_json: one bounded terminal assessment result.
--
-- Intent is immutable after insert; dispatch and result metadata are write-once. These triggers
-- are a backstop, not a substitute for the module's guarded CAS writes. Additive and nullable so
-- ordinary historical runs remain readable without rewriting them.
ALTER TABLE content_job_runs ADD COLUMN research_assessment_intent_json TEXT;
ALTER TABLE content_job_runs ADD COLUMN research_assessment_dispatch_json TEXT;
ALTER TABLE content_job_runs ADD COLUMN research_assessment_result_json TEXT;

CREATE TRIGGER content_job_runs_research_assessment_intent_immutable
BEFORE UPDATE OF research_assessment_intent_json ON content_job_runs
FOR EACH ROW
WHEN OLD.research_assessment_intent_json IS NOT NEW.research_assessment_intent_json
BEGIN
  SELECT RAISE(ABORT, 'research_assessment_intent_immutable');
END;

CREATE TRIGGER content_job_runs_research_assessment_dispatch_write_once
BEFORE UPDATE OF research_assessment_dispatch_json ON content_job_runs
FOR EACH ROW
WHEN OLD.research_assessment_dispatch_json IS NOT NULL
 AND OLD.research_assessment_dispatch_json IS NOT NEW.research_assessment_dispatch_json
BEGIN
  SELECT RAISE(ABORT, 'research_assessment_dispatch_immutable');
END;

CREATE TRIGGER content_job_runs_research_assessment_result_write_once
BEFORE UPDATE OF research_assessment_result_json ON content_job_runs
FOR EACH ROW
WHEN OLD.research_assessment_result_json IS NOT NULL
 AND OLD.research_assessment_result_json IS NOT NEW.research_assessment_result_json
BEGIN
  SELECT RAISE(ABORT, 'research_assessment_result_immutable');
END;

-- Only current assessment-question replies can carry these fields. Existing plain replies keep NULLs.
ALTER TABLE specialist_turns ADD COLUMN previous_turn_id TEXT CHECK (previous_turn_id IS NULL OR topic IS NOT NULL);
ALTER TABLE specialist_turns ADD COLUMN addressed_follow_up TEXT CHECK (addressed_follow_up IS NULL OR previous_turn_id IS NOT NULL);
CREATE INDEX specialist_topic ON specialist_turns(customer_id,site_id,topic,seq) WHERE topic IS NOT NULL;
ALTER TABLE specialist_turns ADD COLUMN follow_up TEXT
  CHECK (follow_up IS NULL OR (state='answered' AND role='marketing' AND topic IS NOT NULL AND intent!='defer'));
ALTER TABLE specialist_turns ADD COLUMN reconsideration TEXT
  CHECK (reconsideration IS NULL OR (state='answered' AND role='marketing' AND topic IS NOT NULL AND intent='answer'
    AND json_valid(reconsideration) AND json_type(reconsideration)='array'));

-- Keep the full attributed reply in the existing ledger, in the same transaction as the turn.
DROP TRIGGER specialist_marketing_reply;
CREATE TRIGGER specialist_marketing_reply AFTER UPDATE OF answer ON specialist_turns
WHEN NEW.role='marketing' AND NEW.answer IS NOT NULL AND OLD.answer IS NULL
BEGIN
  INSERT INTO marketing_messages(customer_id,id,author,actor_id,site_id,body,reply_to,recorded_at)
    VALUES(NEW.customer_id, 'director-' || NEW.id, 'team', 'marketing-director', NEW.site_id,
      NEW.answer || COALESCE(char(10,10) || 'Unapproved advice:' || char(10) || (
        SELECT group_concat(line, char(10,10)) FROM (
          SELECT json_extract(value,'$.opportunity') || ' (r' || json_extract(value,'$.revision') || '): '
            || json_extract(value,'$.advice') AS line
          FROM json_each(NEW.reconsideration) ORDER BY key
        )
      ), '') || COALESCE(char(10,10) || 'Follow-up: ' || NEW.follow_up, ''), NEW.id, NEW.finished);
END;

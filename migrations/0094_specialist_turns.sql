-- A reviewed turn is the durable queue record. The queue itself carries only identifiers.
CREATE TABLE specialist_turns (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('marketing','analytics','today','leads','settings')),
  designation TEXT,
  organization TEXT,
  topic TEXT,
  question TEXT,
  intent TEXT NOT NULL CHECK (intent IN ('answer','discuss','defer')),
  source TEXT,
  days INTEGER NOT NULL CHECK (days IN (7,28,90)),
  body TEXT NOT NULL,
  created TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','working','answered','failed')),
  attempt TEXT NOT NULL,
  expires INTEGER NOT NULL,
  answer TEXT,
  finished TEXT,
  CHECK ((role = 'marketing') = (designation IS NOT NULL AND organization IS NOT NULL)),
  CHECK (role = 'marketing' OR (topic IS NULL AND question IS NULL AND intent = 'discuss')),
  CHECK ((state = 'answered') = (answer IS NOT NULL))
);
CREATE INDEX specialist_thread ON specialist_turns(customer_id,site_id,role,actor,seq);
CREATE UNIQUE INDEX specialist_inflight ON specialist_turns(customer_id,site_id,role,actor)
  WHERE state IN ('queued','working');

-- An explicitly sent draft request retains the director's reply as provenance.
ALTER TABLE chat_messages ADD COLUMN specialist_source TEXT;
-- NULL means no acknowledgement. Saving the words alone does not prove dispatch.
ALTER TABLE chat_messages ADD COLUMN specialist_dispatch TEXT CHECK (specialist_dispatch IN ('queued','failed'));
CREATE INDEX chat_specialist_source ON chat_messages(specialist_source) WHERE specialist_source IS NOT NULL;

-- Share the existing business record atomically. These are notes, never confirmed facts.
CREATE TRIGGER specialist_marketing_note AFTER INSERT ON specialist_turns WHEN NEW.role='marketing'
BEGIN
  INSERT INTO marketing_messages(customer_id,id,author,actor_id,site_id,body,recorded_at)
    VALUES(NEW.customer_id, NEW.id, 'owner', NEW.actor, NEW.site_id, NEW.body, NEW.created);
END;
CREATE TRIGGER specialist_marketing_reply AFTER UPDATE OF answer ON specialist_turns
WHEN NEW.role='marketing' AND NEW.answer IS NOT NULL AND OLD.answer IS NULL
BEGIN
  INSERT INTO marketing_messages(customer_id,id,author,actor_id,site_id,body,reply_to,recorded_at)
    VALUES(NEW.customer_id, 'director-' || NEW.id, 'team', 'marketing-director', NEW.site_id,
      NEW.answer, NEW.id, NEW.finished);
END;

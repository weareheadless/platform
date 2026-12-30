-- Whether an owner approval publishes this item (Editorial brief.policy.publish), or leaves it
-- ready to go out. A content-job item carries the same fact from its delivery authority.
-- Null means the source did not say; the card never guesses.
ALTER TABLE items ADD COLUMN content_publish INTEGER;

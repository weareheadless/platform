-- What a running turn is doing, in the owner's words, so the chat shows work happening
-- instead of a still box for three minutes. Cleared by its answer; never read after it.
ALTER TABLE chat_messages ADD COLUMN progress TEXT;

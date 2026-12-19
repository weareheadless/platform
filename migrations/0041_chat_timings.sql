-- Where an answer's turn spent its time, measured by the workspace that ran it: the whole span,
-- how many tool calls, and each phase it recorded. Stored with the answer so the owner's own
-- question — "why did that take nine minutes?" — is answered in the chat, from a measurement,
-- instead of by asking us. A turn with no marks stores NULL and the chat shows no line.
ALTER TABLE chat_messages ADD COLUMN turn_timings TEXT;

-- A site whose chat is answered by its own workspace on the site-agent API.
--
-- The worker's chat is a general assistant with a fixed set of verbs. The site-agent API is a
-- workspace: the site's repo checked out, a shell, git, the build, a browser, and a model that
-- works the way a person does. When a site has a row here, the chat is forwarded there and the
-- answer is mirrored back into the same conversation, so the owner sees one chat either way.
--
-- One row per site: the API's own conversation id is kept so the next message continues it.
CREATE TABLE IF NOT EXISTS site_agents (
  site_id TEXT PRIMARY KEY,
  base_url TEXT NOT NULL,
  token TEXT NOT NULL,
  conversation_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

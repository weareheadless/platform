-- The repository a site's pages are built from, when the platform knows it.
--
-- A Wix Headless site's pages are code; its content is a CMS. The assistant can already change
-- the content, and could not answer a single question about the layout — it described the header
-- from memory and got it wrong. With this mapping it reads the source read-only (lib/site-code.ts)
-- and names the file and line that would have to change. It stays a per-site mapping: the repo is
-- the tenant's identity, like its Worker or its domain, and the tools and prompt are identical
-- for every tenant.
ALTER TABLE sites ADD COLUMN code_repo TEXT;

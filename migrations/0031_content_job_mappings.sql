-- Two facts a content job needs and the existing rows did not hold.
--
-- 1. The Editorial tenant, as a per-site mapping. `bindings` already carries a customer-level
--    `editorial_tenant` issued by the other app; that stays the fallback. Editorial's decision
--    is that each job names its tenant from an externally issued per-site mapping, and a
--    customer can own more than one site, so the site connection is where the per-site value
--    belongs. It is nullable on purpose: no default, no copy of the customer id. A job whose
--    site has neither mapping holds with `editorial_tenant_unmapped` before any call.
ALTER TABLE site_connections ADD COLUMN editorial_tenant TEXT;

-- 2. What the evidence manifest said, kept on the run that pinned it.
--
--    The provider's compose answer is only `{id, hash}`; the count is derived from
--    `passages.length` in the document, and the gaps live only in that document. Persisting
--    both is what lets a resumed execution rebuild the manifest it names without composing a
--    second one, and what makes `gaps` visible on the run and the artifact. Nullable: rows
--    written before this migration have neither fact.
ALTER TABLE content_job_runs ADD COLUMN provider_manifest_item_count INTEGER;
ALTER TABLE content_job_runs ADD COLUMN provider_gaps_json TEXT;

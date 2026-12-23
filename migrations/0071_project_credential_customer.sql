-- The CrawlSEO document credential belongs to the account, not to a copied CrawlSEO id.
--
-- The platform names its tenants to CrawlSEO by its own ids (`platform:<customerId>`), so the
-- `crawlseo_project` binding is no longer how a credential is found. The row keeps the project and
-- workspace ids CrawlSEO issued with the token (the document API names them) and gains the
-- account it was issued for. Additive: applied before the dashboard that reads it is deployed,
-- while the bindings still exist to backfill from. 0072 removes the bindings afterwards.
ALTER TABLE project_credentials ADD COLUMN customer_id TEXT;

UPDATE project_credentials
   SET customer_id = (
     SELECT b.customer_id FROM bindings b
      WHERE b.system = 'crawlseo_project' AND b.value = project_credentials.project_id
   )
 WHERE customer_id IS NULL;

CREATE UNIQUE INDEX project_credentials_customer ON project_credentials (customer_id);

-- A customer is a Clerk organisation: Clerk issues the id, so it is a binding like the others.
-- SQLite cannot widen a CHECK, so the table is rebuilt with the same rows and indexes.
CREATE TABLE bindings_new (
  customer_id TEXT NOT NULL REFERENCES customers(id),
  system      TEXT NOT NULL CHECK (system IN (
                'crawlseo_project','crawlseo_site','editorial_tenant','cicero_brand',
                'site_agent_tenant','hubspot_portal','wix_site','platform','clerk_org')),
  value       TEXT NOT NULL,
  note        TEXT,
  PRIMARY KEY (customer_id, system, value)
);
INSERT INTO bindings_new (customer_id, system, value, note) SELECT customer_id, system, value, note FROM bindings;
DROP TABLE bindings;
ALTER TABLE bindings_new RENAME TO bindings;
CREATE UNIQUE INDEX bindings_issued_value ON bindings(system, value) WHERE system != 'platform';
CREATE INDEX bindings_customer ON bindings(customer_id);

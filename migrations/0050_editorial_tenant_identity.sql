-- The canonical Editorial tenant of a customer is its customer id.
--
-- Editorial has no tenant registry: a tenant is any path-safe identifier, and the platform may
-- name any tenant. The customer id is stable, path-safe for every customer created by the
-- platform, and identical for every tenant, so the platform establishes the customer-level
-- `editorial_tenant` binding once (here for existing customers, and at customer creation in
-- apps/web/src/lib/accounts.ts). It is never computed or substituted at read time. A site
-- connection's own explicit `site_connections.editorial_tenant` still wins and is untouched.
--
-- 1. A customer that already carries its own id as an Editorial tenant had extra values from
--    earlier per-tenant mappings; those made the customer-level mapping ambiguous. Keep the
--    canonical row and delete only the other `editorial_tenant` rows of that same customer.
DELETE FROM bindings
WHERE system = 'editorial_tenant'
  AND value <> customer_id
  AND EXISTS (
    SELECT 1
    FROM bindings AS canonical
    WHERE canonical.customer_id = bindings.customer_id
      AND canonical.system = 'editorial_tenant'
      AND canonical.value = bindings.customer_id
  );

-- 2. Every customer with no Editorial tenant binding at all gets its canonical one, but only
--    when its id is path-safe: ^[A-Za-z0-9._-]+$. A customer with several ambiguous values
--    and no customer-id value is left untouched for an explicit decision. Other systems'
--    bindings are never read or modified. OR IGNORE keeps a rerun a no-op and also leaves a
--    row alone if another customer was already issued this value.
INSERT OR IGNORE INTO bindings (customer_id, system, value, note)
SELECT c.id, 'editorial_tenant', c.id, 'Canonical Editorial tenant'
FROM customers AS c
WHERE c.id <> ''
  AND c.id NOT GLOB '*[^A-Za-z0-9._-]*'
  AND NOT EXISTS (
    SELECT 1
    FROM bindings AS b
    WHERE b.customer_id = c.id
      AND b.system = 'editorial_tenant'
  );

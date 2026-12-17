/**
 * What a content job needs to name its destination in two other apps.
 *
 * Nothing here is a new identity. Each value is an externally issued mapping the platform
 * already stores:
 *
 * - `editorial_tenant`: the Editorial tenant. A site connection may carry its own explicit
 *   mapping (`site_connections.editorial_tenant`, added in `0031_content_job_mappings.sql`),
 *   which wins unchanged. Otherwise the customer-level `editorial_tenant` binding is used.
 *   The canonical customer-level binding is the customer id, established once by the platform
 *   at customer creation (`apps/web/src/lib/accounts.ts`, and for existing customers in
 *   `0050_editorial_tenant_identity.sql`) identically for every tenant; it is a stored binding,
 *   never computed or substituted at read time, and a customer id is never used as a stand-in
 *   when no binding is present. A job with no binding at either level holds.
 * - `crawlseo_site` / `crawlseo_project`: the platform's own site and project identity in
 *   CrawlSEO. The evidence provider reads the owner context through exactly these two, and
 *   its `siteId` must agree with the platform's statement or it answers `409 site_mismatch`.
 * - `site_connections.site_ref`: the provider's own site id (a Wix metaSiteId), used as the
 *   Editorial destination's `site_id` when one exists.
 *
 * A missing value is a coded hold before any external call. The customer id is never used as
 * a stand-in for any of them, and one value is never copied into another's field.
 */
import { all, first } from "./db";
import type { D1Database } from "./d1";

export type ContentJobMapping = {
  /** The platform customer id, sent as the provider's `tenantId` and in metadata only. */
  tenantId: string;
  /** The Editorial tenant named in the brief. */
  editorialTenant: string;
  /** The CrawlSEO site id: the provider's `siteId`. Null when the tenant has no site mapped. */
  siteId: string | null;
  /** The CrawlSEO project id: the provider's `projectId`. */
  projectId: string;
  /**
   * The destination's own site id for Editorial (`destination.site_id`). The site
   * connection's `site_ref` when there is one; otherwise the issued CrawlSEO site id, which is
   * the only site identity the platform has for this mapping. Null for a job with no
   * destination and no site: the artifact is the product, and there is no host to name.
   */
  destinationSiteId: string | null;
  /** The destination's public domain, when the site row has one. */
  domain: string | null;
};

export type MappingResult =
  | { state: "ok"; mapping: ContentJobMapping }
  | { state: "missing"; code: "editorial_tenant_unmapped" | "destination_not_mapped"; detail: string };

type BindingRow = { system: string; value: string; note: string | null };

/** One mapping per system. Two values is an unmapped ambiguity, never a first-row pick. */
function oneBinding(bindings: BindingRow[], system: string): { value: string | null; ambiguous: boolean } {
  const values = bindings.filter((binding) => binding.system === system).map((binding) => binding.value);
  return { value: values.length === 1 ? values[0]! : null, ambiguous: values.length > 1 };
}

export async function readContentJobMapping(
  database: D1Database,
  customerId: string,
  reference: string,
): Promise<MappingResult> {
  if (!customerId) {
    return { state: "missing", code: "destination_not_mapped", detail: "That destination is not connected to this account." };
  }
  // An empty reference is a job whose product is its artifact: there is no destination to
  // authorise, and no site row to find. Its evidence still comes from the account's issued
  // project (and site, when one is mapped), so the same reads below apply.
  const ref = reference.trim();

  const site = ref
    ? await first<{ id: string; domain: string | null }>(
        database.prepare("SELECT id, domain FROM sites WHERE customer_id = ?1 AND id = ?2 LIMIT 1").bind(customerId, ref),
      )
    : null;
  const bindings = await all<BindingRow>(
    database.prepare("SELECT system, value, note FROM bindings WHERE customer_id = ?1 ORDER BY system, value").bind(customerId),
  );
  // The reference is authorised the same way `destinationAuthorised` reads it: an owned site
  // row, or a value issued to this customer. Anything else is not a destination.
  if (ref && !site && !bindings.some((binding) => binding.value === ref)) {
    return { state: "missing", code: "destination_not_mapped", detail: "That destination is not connected to this account." };
  }

  const connection = site
    ? await first<{ editorialTenant: string | null; siteRef: string | null }>(
        database
          .prepare(
            `SELECT editorial_tenant AS editorialTenant, site_ref AS siteRef
               FROM site_connections WHERE site_id = ?1 AND status != 'revoked' LIMIT 1`,
          )
          .bind(site.id),
      )
    : null;

  const editorial = oneBinding(bindings, "editorial_tenant");
  if (editorial.ambiguous) {
    return {
      state: "missing",
      code: "editorial_tenant_unmapped",
      detail: "This account has more than one Editorial tenant mapping, so there is no single tenant to name.",
    };
  }
  // The site's own mapping wins; the customer-level issued binding is the fallback, not a default.
  const editorialTenant = (connection?.editorialTenant ?? editorial.value ?? "").trim();
  if (!editorialTenant) {
    return {
      state: "missing",
      code: "editorial_tenant_unmapped",
      detail: "This site has no Editorial tenant mapping, so Editorial cannot be named.",
    };
  }

  const project = oneBinding(bindings, "crawlseo_project");
  // One binding is the account's site mapping. With several sites, provisioned bindings carry
  // their dashboard site id in `note` (`site:<id>`): the referenced site resolves to its own
  // binding; anything still ambiguous (or a job with no site reference) holds, never a first pick.
  const siteBindings = bindings.filter((binding) => binding.system === "crawlseo_site");
  let providerSite: { value: string | null; ambiguous: boolean };
  if (siteBindings.length <= 1) {
    providerSite = { value: siteBindings[0]?.value ?? null, ambiguous: false };
  } else {
    const own = site ? siteBindings.filter((binding) => binding.note === `site:${site.id}`) : [];
    providerSite = own.length === 1 ? { value: own[0]!.value, ambiguous: false } : { value: null, ambiguous: true };
  }
  if (project.ambiguous || providerSite.ambiguous) {
    return {
      state: "missing",
      code: "destination_not_mapped",
      detail: "This account has more than one CrawlSEO mapping, so the provider cannot be given one site and project.",
    };
  }
  if (!project.value) {
    return {
      state: "missing",
      code: "destination_not_mapped",
      detail: "This destination has no CrawlSEO project mapping, so no evidence can be composed for it.",
    };
  }
  // A site is optional: the provider records `site_unmapped` and composes from the project's
  // research and the owner's context. A job with no destination is exactly that tenant.
  if (ref && !providerSite.value) {
    return {
      state: "missing",
      code: "destination_not_mapped",
      detail: "This destination has no CrawlSEO site mapping, so no evidence can be composed for it.",
    };
  }

  return {
    state: "ok",
    mapping: {
      tenantId: customerId,
      editorialTenant,
      siteId: providerSite.value ?? null,
      projectId: project.value,
      destinationSiteId: connection?.siteRef?.trim() || providerSite.value || null,
      domain: site?.domain?.trim() || null,
    },
  };
}

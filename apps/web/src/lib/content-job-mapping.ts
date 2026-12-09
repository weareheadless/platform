/**
 * What a content job needs to name its destination in two other apps.
 *
 * Nothing here is a new identity. Each value is an externally issued mapping the platform
 * already stores:
 *
 * - `editorial_tenant`: the Editorial tenant. A site connection may carry its own mapping
 *   (`site_connections.editorial_tenant`, added in `0031_content_job_mappings.sql`); when it
 *   does not, the customer-level binding issued by the other app is used. Neither is a
 *   default: a job with neither holds.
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
  /** The CrawlSEO site id: the provider's `siteId`. */
  siteId: string;
  /** The CrawlSEO project id: the provider's `projectId`. */
  projectId: string;
  /**
   * The destination's own site id for Editorial (`destination.site_id`). The site
   * connection's `site_ref` when there is one; otherwise the issued CrawlSEO site id, which is
   * the only site identity the platform has for this mapping. Editorial only produces for a
   * content job (`policy.publish=false`), so no adapter reads it.
   */
  destinationSiteId: string;
  /** The destination's public domain, when the site row has one. */
  domain: string | null;
};

export type MappingResult =
  | { state: "ok"; mapping: ContentJobMapping }
  | { state: "missing"; code: "editorial_tenant_unmapped" | "destination_not_mapped"; detail: string };

type BindingRow = { system: string; value: string };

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
  if (!customerId || !reference) {
    return { state: "missing", code: "destination_not_mapped", detail: "That destination is not connected to this account." };
  }

  const site = await first<{ id: string; domain: string | null }>(
    database.prepare("SELECT id, domain FROM sites WHERE customer_id = ?1 AND id = ?2 LIMIT 1").bind(customerId, reference),
  );
  const bindings = await all<BindingRow>(
    database.prepare("SELECT system, value FROM bindings WHERE customer_id = ?1 ORDER BY system, value").bind(customerId),
  );
  // The reference is authorised the same way `destinationAuthorised` reads it: an owned site
  // row, or a value issued to this customer. Anything else is not a destination.
  if (!site && !bindings.some((binding) => binding.value === reference)) {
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
  const providerSite = oneBinding(bindings, "crawlseo_site");
  if (project.ambiguous || providerSite.ambiguous) {
    return {
      state: "missing",
      code: "destination_not_mapped",
      detail: "This account has more than one CrawlSEO mapping, so the provider cannot be given one site and project.",
    };
  }
  if (!project.value || !providerSite.value) {
    const missing = !project.value ? "project" : "site";
    return {
      state: "missing",
      code: "destination_not_mapped",
      detail: `This destination has no CrawlSEO ${missing} mapping, so no evidence can be composed for it.`,
    };
  }

  return {
    state: "ok",
    mapping: {
      tenantId: customerId,
      editorialTenant,
      siteId: providerSite.value,
      projectId: project.value,
      destinationSiteId: connection?.siteRef?.trim() || providerSite.value,
      domain: site?.domain?.trim() || null,
    },
  };
}

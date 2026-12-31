export type DashboardSiteSelection =
  | { ok: true; siteId: string | null }
  | { ok: false; reason: "unknown" | "ambiguous" };

/** Resolve an owned dashboard site without ever choosing among siblings. */
export function resolveDashboardSiteSelection(
  ownedSiteIds: readonly string[],
  requestedSiteId?: string | string[] | null,
): DashboardSiteSelection {
  if (Array.isArray(requestedSiteId)) return { ok: false, reason: "ambiguous" };
  if (requestedSiteId != null) {
    return requestedSiteId !== "" && requestedSiteId === requestedSiteId.trim() && ownedSiteIds.includes(requestedSiteId)
      ? { ok: true, siteId: requestedSiteId }
      : { ok: false, reason: "unknown" };
  }
  if (ownedSiteIds.length === 0) return { ok: true, siteId: null };
  if (ownedSiteIds.length === 1) return { ok: true, siteId: ownedSiteIds[0]! };
  return { ok: false, reason: "ambiguous" };
}

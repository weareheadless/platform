/**
 * The website the assistant is about, resolved on the server for every read and every turn.
 *
 * The browser names the site the owner selected: the path's site, else the screen's `?siteId=` /
 * `?marketingSite=` scope (the top bar's own rule, `scopeOf` in section-nav). That name is only a
 * request. It is honoured when the site belongs to this exact customer and is ready; anything
 * else is refused, never replaced by a sibling. With no selection, a business with one ready
 * website gets that website, and a business with several must choose: the assistant never
 * picks among siblings on its own.
 */
import type { D1Database } from "./d1";
import { all } from "./db";
import { readSiteForCustomer, type SiteRow } from "./sites";

export type AssistantSiteChoice = { id: string; name: string };

export type AssistantSite =
  | { ok: true; site: SiteRow }
  | {
      ok: false;
      /** none: no ready website; choose: several and none selected; unknown: not this customer's
       * website (or not a usable id); not_ready: this customer's, but not ready. */
      reason: "none" | "choose" | "unknown" | "not_ready";
      sites: AssistantSiteChoice[];
    };

export async function readyAssistantSites(database: D1Database, customerId: string): Promise<AssistantSiteChoice[]> {
  const rows = await all<{ id: string; name: string | null }>(
    database
      .prepare("SELECT id, name FROM sites WHERE customer_id = ?1 AND status = 'ready' ORDER BY created_at, id")
      .bind(customerId),
  );
  return rows.map((row) => ({ id: row.id, name: row.name ?? row.id }));
}

export async function resolveAssistantSite(database: D1Database, customerId: string, requested: unknown): Promise<AssistantSite> {
  const sites = await readyAssistantSites(database, customerId);
  if (requested !== null && requested !== undefined) {
    if (typeof requested !== "string" || !requested || requested !== requested.trim()) {
      return { ok: false, reason: "unknown", sites };
    }
    const site = await readSiteForCustomer(database, customerId, requested);
    if (!site) return { ok: false, reason: "unknown", sites };
    if (site.status !== "ready") return { ok: false, reason: "not_ready", sites };
    return { ok: true, site };
  }
  if (sites.length === 0) return { ok: false, reason: "none", sites };
  if (sites.length > 1) return { ok: false, reason: "choose", sites };
  const site = await readSiteForCustomer(database, customerId, sites[0]!.id);
  return site && site.status === "ready" ? { ok: true, site } : { ok: false, reason: "none", sites };
}

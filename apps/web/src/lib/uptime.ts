import { all } from "./db";
import type { D1Database } from "./d1";

type Site = { id: string; domain: string | null; domain_status: string | null; url: string | null };

export function publicUrl(site: Pick<Site, "domain" | "domain_status" | "url">): string | null {
  if (site.domain_status === "active" && site.domain) return `https://${site.domain}/`;
  return site.url || null;
}

export async function checkSites(
  database: D1Database,
  deps: { fetch: typeof fetch } = { fetch },
  nowMs = Date.now(),
): Promise<{ checked: number; down: number }> {
  const sites = await all<Site>(database.prepare(
    `SELECT s.id, s.domain, s.domain_status, s.url FROM sites s JOIN customers c ON c.id = s.customer_id
      WHERE c.status != 'retired' AND s.status = 'ready'`,
  ));
  const now = new Date(nowMs).toISOString();
  let checked = 0;
  let down = 0;
  let next = 0;
  const worker = async () => {
    while (next < sites.length) {
      const site = sites[next++]!;
      const url = publicUrl(site);
      if (!url) continue;
      let status: number | null = null;
      let error: string | null = null;
      try {
        const response = await deps.fetch(url, {
          method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000),
          headers: { "user-agent": "WeAreHeadless/uptime" },
        });
        status = response.status;
        try { await response.body?.cancel(); } catch { /* body cancellation is best effort */ }
        if (status < 200 || status > 399) error = `HTTP ${status}`;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        error = `unreachable: ${message}`.slice(0, 200);
      }
      const failed = error !== null;
      checked++;
      if (failed) down++;
      await database.prepare(
        `INSERT INTO site_uptime (site_id,url,checked_at,status,error,failures,down_since)
         VALUES (?1,?2,?3,?4,?5,CASE WHEN ?5 IS NULL THEN 0 ELSE 1 END,CASE WHEN ?5 IS NULL THEN NULL ELSE ?3 END)
         ON CONFLICT(site_id) DO UPDATE SET url=excluded.url, checked_at=excluded.checked_at,
           status=excluded.status, error=excluded.error,
           failures=CASE WHEN excluded.error IS NULL THEN 0 ELSE site_uptime.failures+1 END,
           down_since=CASE WHEN excluded.error IS NULL THEN NULL ELSE COALESCE(site_uptime.down_since,excluded.checked_at) END`,
      ).bind(site.id, url, now, status, error).run();
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, sites.length) }, worker));
  return { checked, down };
}

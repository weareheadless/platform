import { z } from "zod";
import { crawlseoGet } from "./crawlseo";
import type { D1Database } from "./d1";
import { readMarketingRefs, type MarketingViewer } from "./marketing-strategy";

const period = z.object({
  start: z.string().date(), end: z.string().date(), days: z.number().int().min(0).max(28),
  clicks: z.number().int().nonnegative().nullable(), impressions: z.number().int().nonnegative().nullable(),
}).refine(p => Date.parse(p.end) - Date.parse(p.start) === 27 * 86400000 &&
  (p.days === 28 ? p.clicks !== null && p.impressions !== null : p.clicks === null && p.impressions === null));
const scope = z.object({ business: z.string(), project: z.string(), site: z.string() });
const impact = z.object({ scope, url: z.string(), verified: z.string(), mature: z.boolean(), before: period, after: period });
type Site = { id: string; domain: string | null; url: string | null };
type Receipt = { id: string; jobId: string; subject: string | null; url: string; verified: string };

function host(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.host : null;
  } catch { return null; }
}

// A successful draft or an approved artifact alone cannot establish publication.
// Only select fields needed by the dashboard; never expose destination content.
export async function verifiedPages(db: D1Database, customer: string, site: string) {
  const [sites, runs] = await Promise.all([
    db.prepare(`SELECT id, url, CASE WHEN domain_status='active' THEN domain END AS domain
      FROM sites WHERE customer_id=? AND status='ready'`).bind(customer).all<Site>(),
    db.prepare(`SELECT r.id, r.job_id AS jobId, json_extract(r.definition_json,'$.subject') AS subject,
        json_extract(r.delivery_receipt,'$.url') AS url, json_extract(r.delivery_receipt,'$.readAt') AS verified
      FROM content_job_runs r JOIN content_jobs j ON j.id=r.job_id
      WHERE j.customer_id=? AND r.outcome='succeeded'
        AND json_extract(r.definition_json,'$.customerId')=j.customer_id
        AND json_extract(r.definition_json,'$.jobId')=r.job_id
        AND json_extract(r.definition_json,'$.definitionRevision')=r.definition_revision
        AND json_extract(r.definition_json,'$.delivery')='publish'
        AND r.approval_hash=r.artifact_hash AND length(r.artifact_hash)>0 AND length(r.approval_actor)>0
        AND json_extract(r.delivery_receipt,'$.state')='ok'
        AND json_type(r.delivery_receipt,'$.live')='true'
        AND json_extract(r.delivery_receipt,'$.entryId')=r.external_entry_id
         AND length(r.external_entry_id)>0 AND length(r.external_revision)>0
         AND json_extract(r.delivery_receipt,'$.revision')=r.external_revision
      ORDER BY verified DESC, r.id DESC`).bind(customer).all<Receipt>(),
  ]);
  return runs.results.filter(row => {
    if (!z.string().datetime().safeParse(row.verified).success || !/^https?:\/\//.test(row.url)) return false;
    const target = host(row.url);
    if (!target || Date.parse(row.verified) > Date.now()) return false;
    const matches = sites.results.filter(s => host(s.domain) === target || host(s.url) === target);
    return matches.length === 1 && matches[0]!.id === site;
  });
}

export async function readPageResult(db: D1Database, viewer: MarketingViewer, customerId: string, siteId: string,
  measure: boolean) {
  if (!await viewer.canAccess(customerId)) return null;
  const pages = await verifiedPages(db, customerId, siteId);
  const latest = pages[0];
  if (!latest) return { count: 0, latest: null, result: null };
  const summary = { count: pages.length, latest, result: null };
  const fallback = async () => await viewer.canAccess(customerId) ? summary : null;
  if (!measure) return fallback();
  const target = { customerId, siteId };
  const refs = await readMarketingRefs(db, target);
  if (!refs) return fallback();
  const base = `/api/internal/platform/projects/${encodeURIComponent(refs.projectRef)}/strategy`;
  const params = new URLSearchParams({ siteId: refs.siteRef });
  try {
    const native = scope.parse(await crawlseoGet(`${base}/scope?${params}`));
    if (native.business !== customerId) return fallback();
    params.set("url", latest.url);
    params.set("verified", latest.verified);
    const result = impact.parse(await crawlseoGet(`${base}/page-impact?${params}`));
    const pacific = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
    });
    const anchor = Date.parse(pacific.format(new Date(latest.verified)));
    if (result.scope.site !== native.site || result.scope.project !== native.project ||
      result.scope.business !== customerId || latest.url !== result.url || latest.verified !== result.verified ||
      Date.parse(result.before.end) !== anchor - 86400000 || Date.parse(result.after.start) !== anchor + 86400000 ||
      result.mature !== (pacific.format(new Date()) > result.after.end)) return fallback();
    if (!await readMarketingRefs(db, target) || !await viewer.canAccess(customerId)) return null;
    return { ...summary, result };
  } catch { return fallback(); }
}

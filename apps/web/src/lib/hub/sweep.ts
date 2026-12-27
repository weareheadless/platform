import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "../d1";
import { all, first } from "../db";
import { requireSetting } from "../env";
import type { SiteRow } from "../sites";
import { claim, DEFAULT_DEPS, deliverHubRun, runHubEvent, STALE_QUEUED_MS, type HubDeps } from "./events";

type Run = { id: string; site_id: string; event_type: string; ref: string; ability: string; attempts: number; updated_at: string };
type SweepSite = Pick<SiteRow, "id" | "customer_id" | "status" | "provider">;
type Item = { id?: string; data?: Record<string, unknown> };
export type HubSweepDeps = HubDeps & {
  readPreviews?: (siteId: string) => Promise<Item[]>;
};

async function readPreviews(siteId: string): Promise<Item[]> {
  const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
  const page = await siteApi<{ items?: Item[] }>(siteId, key, "/_emdash/api/content/submissions?limit=30");
  return page.items ?? [];
}

export async function sweepHubDeliveries(
  database: D1Database,
  now = Date.now(),
  deps: HubSweepDeps = { ...DEFAULT_DEPS, readPreviews },
): Promise<{ retried: number; checked: number; stale: number; missing: number }> {
  const staleRows = await all<Run>(database.prepare(
    `SELECT id,site_id,event_type,ref,ability,attempts,updated_at FROM hub_runs
      WHERE status='queued' AND attempts >= 3 AND updated_at < ?1`,
  ).bind(new Date(now - STALE_QUEUED_MS).toISOString()));
  if (staleRows.length > 0) {
    await database.prepare(
      `UPDATE hub_runs SET status='failed',error='the delivery did not finish',updated_at=?1
        WHERE status='queued' AND attempts >= 3 AND updated_at < ?2`,
    ).bind(new Date(now).toISOString(), new Date(now - STALE_QUEUED_MS).toISOString()).run();
    for (const row of staleRows) console.error("[hub] gave up", row.site_id, row.ref, row.ability);
  }

  const retryRows = await all<Run>(database.prepare(
    `SELECT id,site_id,event_type,ref,ability,attempts,updated_at FROM hub_runs
      WHERE (status='failed' AND attempts < 3
          AND julianday(updated_at) <= julianday(?1) - (attempts * 5.0 / 1440.0))
        OR (status='queued' AND attempts < 3 AND updated_at < ?2)
      ORDER BY updated_at ASC LIMIT 20`,
  ).bind(new Date(now).toISOString(), new Date(now - STALE_QUEUED_MS).toISOString()));
  let retried = 0;
  for (const run of retryRows) {
    const runId = await claim(database, {
      siteId: run.site_id, eventType: run.event_type, ref: run.ref, ability: run.ability,
    }, now);
    if (!runId) continue;
    const site = await first<{ id: string; customer_id: string }>(
      database.prepare("SELECT id, customer_id FROM sites WHERE id=?1").bind(run.site_id),
    );
    if (!site) continue;
    await deliverHubRun(database, site, {
      siteId: run.site_id, eventType: run.event_type, ref: run.ref, ability: run.ability,
    }, runId, deps);
    retried++;
  }
  const sites = await all<SweepSite>(database.prepare(
    `SELECT s.id,s.customer_id,s.status,s.provider FROM sites s LEFT JOIN hub_sweep h ON h.site_id=s.id
      WHERE s.status='ready' AND s.provider='emdash'
      ORDER BY h.checked_at ASC LIMIT 5`,
  ));
  let missing = 0;
  for (const site of sites) {
    try {
      const items = await (deps.readPreviews ?? readPreviews)(site.id);
      for (const item of items) {
        const id = typeof item.id === "string" ? item.id : "";
        const receivedAt = Date.parse(String(item.data?.received_at ?? ""));
        if (!id || !Number.isFinite(receivedAt) || receivedAt < now - 24 * 60 * 60_000 || receivedAt > now - 2 * 60_000) continue;
        const existing = await first<{ ack_id: string | null }>(database.prepare(
          `SELECT ack.id AS ack_id FROM hub_runs AS owner
            LEFT JOIN hub_runs AS ack ON ack.site_id=owner.site_id AND ack.event_type=owner.event_type
              AND ack.ref=owner.ref AND ack.ability='mail.deliver:ack'
            WHERE owner.site_id=?1 AND owner.event_type='form.submitted' AND owner.ref=?2 AND owner.ability='mail.deliver'`,
        ).bind(site.id, id));
        if (!existing) {
          await runHubEvent(database, { v: 1, site: site.id, submission: id }, deps);
          missing++;
        } else if (existing.ack_id === null) {
          // The request may have ended between the two claims. Leave existing retries to the backoff loop.
          const key = { siteId: site.id, eventType: "form.submitted", ref: id, ability: "mail.deliver:ack" };
          const runId = await claim(database, key, now);
          if (runId) {
            await deliverHubRun(database, site, key, runId, deps);
            missing++;
          }
        }
      }
    } catch (error) {
      console.error("[hub-sweep] site read failed", site.id, error);
    } finally {
      await database.prepare(
        `INSERT INTO hub_sweep(site_id,checked_at) VALUES(?1,?2)
          ON CONFLICT(site_id) DO UPDATE SET checked_at=excluded.checked_at`,
      ).bind(site.id, new Date(now).toISOString()).run();
    }
  }
  return { retried, checked: sites.length, stale: staleRows.length, missing };
}

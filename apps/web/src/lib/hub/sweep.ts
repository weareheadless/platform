import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "../d1";
import { all, first } from "../db";
import { requireSetting } from "../env";
import type { SiteRow } from "../sites";
import { claim, DEFAULT_DEPS, deliverHubRun, runHubEvent, STALE_QUEUED_MS, type HubDeps } from "./events";

type Run = { id: string; site_id: string; event_type: string; ref: string; ability: string; attempts: number; updated_at: string };
type SweepSite = Pick<SiteRow, "id" | "customer_id" | "status" | "provider">;
type Item = { id?: string; createdAt?: string; data?: Record<string, unknown> };
export type HubSweepDeps = HubDeps & {
  readPreviews?: (siteId: string) => Promise<Item[]>;
};

const DAY = 24 * 60 * 60_000;
/** New recoveries per site per sweep; the oldest wait longest, so they go first. */
const RECOVERY_LIMIT = 5;

async function* previewPages(siteId: string, now: number, read: HubSweepDeps["readPreviews"]) {
  if (read) {
    yield await read(siteId);
    return;
  }
  const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
  const params = new URLSearchParams({ limit: "100" });
  const seen = new Set<string>();
  while (true) {
    const page = await siteApi<{ items: Item[]; nextCursor?: string }>(siteId, key, `/_emdash/api/content/submissions?${params}`);
    if (!Array.isArray(page.items)) throw new Error("Invalid submissions page");
    yield page.items;
    // EmDash orders by creation time descending. Intake stamps received_at before insertion.
    if (!page.nextCursor || Date.parse(page.items.at(-1)?.createdAt ?? "") < now - DAY) return;
    if (!page.items.length || seen.has(page.nextCursor)) throw new Error("Submissions cursor did not advance");
    seen.add(page.nextCursor);
    params.set("cursor", page.nextCursor);
  }
}

/** A lead that still needs a recovery, with the time the site received it. */
type Recovery = { id: string; receivedAt: number };

/** Keep only the oldest five candidates, so scanning the whole window stays bounded. */
function offerOldest(candidates: Recovery[], candidate: Recovery): void {
  if (candidates.some((row) => row.id === candidate.id)) return;
  const at = candidates.findIndex((row) =>
    candidate.receivedAt < row.receivedAt
      || (candidate.receivedAt === row.receivedAt && candidate.id < row.id),
  );
  const index = at === -1 ? candidates.length : at;
  if (index >= RECOVERY_LIMIT) return;
  candidates.splice(index, 0, candidate);
  if (candidates.length > RECOVERY_LIMIT) candidates.pop();
}

/** Existing owner and acknowledgement runs for the given submissions. */
async function claimedRuns(database: D1Database, siteId: string, ids: string[]) {
  const rows = await all<{ ref: string; ability: string }>(database.prepare(
    `SELECT ref, ability FROM hub_runs WHERE site_id=?1 AND event_type='form.submitted'
      AND ref IN (SELECT value FROM json_each(?2)) AND ability IN ('mail.deliver','mail.deliver:ack')`,
  ).bind(siteId, JSON.stringify(ids)));
  return {
    owners: new Set(rows.filter(row => row.ability === "mail.deliver").map(row => row.ref)),
    acks: new Set(rows.filter(row => row.ability === "mail.deliver:ack").map(row => row.ref)),
  };
}

/**
 * The oldest recoveries still missing across every page the site will show.
 *
 * The site's list is newest first, so a site that keeps receiving more than the per-visit
 * allowance would deliver the newest each sweep and starve the rest until they leave the 24h
 * window. Candidates are kept as the five oldest only; the arrival order of pages is irrelevant.
 */
async function oldestRecoveries(
  database: D1Database,
  siteId: string,
  now: number,
  read: HubSweepDeps["readPreviews"],
) {
  const candidates: Recovery[] = [];
  let readError: unknown;
  try {
    for await (const items of previewPages(siteId, now, read)) {
      const eligible = new Map<string, number>();
      for (const item of items) {
        const received = Date.parse(String(item.data?.received_at ?? ""));
        if (typeof item.id === "string" && item.id && received >= now - DAY && received <= now - 2 * 60_000) {
          eligible.set(item.id, received);
        }
      }
      if (!eligible.size) continue;
      const { owners, acks } = await claimedRuns(database, siteId, [...eligible.keys()]);
      for (const [id, receivedAt] of eligible) {
        if (!owners.has(id) || !acks.has(id)) offerOldest(candidates, { id, receivedAt });
      }
    }
  } catch (error) {
    // A later page failing must not discard recoveries already found on earlier pages.
    readError = error;
  }
  return { candidates, readError };
}

export async function sweepHubDeliveries(
  database: D1Database,
  now = Date.now(),
  deps: HubSweepDeps = DEFAULT_DEPS,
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
      // Scan the whole window first, keeping only the oldest five missing recoveries. The list
      // route is newest first, so delivering per page would starve the oldest until they expire.
      const { candidates, readError } = await oldestRecoveries(database, site.id, now, deps.readPreviews);
      if (readError) console.error("[hub-sweep] site read failed", site.id, readError);
      if (candidates.length) {
        // Re-read claims now: a concurrent sweep may have handled some while this scan ran.
        const { owners, acks } = await claimedRuns(database, site.id, candidates.map((row) => row.id));
        for (const candidate of candidates) {
          const id = candidate.id;
          if (!owners.has(id)) {
            await runHubEvent(database, { v: 1, site: site.id, submission: id }, deps);
          } else if (!acks.has(id)) {
            // Interrupted between claims. Existing failed runs belong to the backoff loop.
            const key = { siteId: site.id, eventType: "form.submitted", ref: id, ability: "mail.deliver:ack" };
            const runId = await claim(database, key, now);
            if (!runId) continue;
            await deliverHubRun(database, site, key, runId, deps);
          } else continue;
          missing++;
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

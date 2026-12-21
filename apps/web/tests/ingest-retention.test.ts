import { beforeEach, describe, expect, it, vi } from "vitest";

const cloud = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: cloud.env }),
}));

import { sweepIngestRetention } from "@/lib/ingest/retention";
import { createWorld, type IngestTestWorld } from "./fixtures/ingest-fixtures";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const SOURCE = "srv-content-platform";
const HASH = (c: string) => c.repeat(64);

let world: IngestTestWorld;

beforeEach(async () => {
  world = await createWorld();
  cloud.env = { INGEST_EVIDENCE: world.bucket };
});

function addRecord(site: string, externalId: string, acceptedAt: string, payloadKey: string | null, revision = 1) {
  world.sqlite
    .prepare(
      `INSERT INTO ingest_records
        (site_id, source, external_id, revision, semantic_hash, content_hash, state_json, cms_json,
         observed_at, accepted_at, availability, withdrawn, withdrawn_at, replacement_source_id, payload_r2_key)
       VALUES (?, ?, ?, ?, ?, ?, '{}', NULL, ?, ?, 'available', 0, NULL, NULL, ?)`,
    )
    .run(site, SOURCE, externalId, revision, HASH("a"), HASH("b"), acceptedAt, acceptedAt, payloadKey);
}

function addEvent(site: string, externalId: string, acceptedAt: string, payloadKey: string | null, revision = 1) {
  world.sqlite
    .prepare(
      `INSERT INTO ingest_events
        (id, site_id, source, external_id, revision, semantic_hash, content_hash, event, availability,
         observed_at, accepted_at, payload_r2_key, detail_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'accepted', 'available', ?, ?, ?, NULL)`,
    )
    .run(`evt_${site}_${externalId}_${revision}`, site, SOURCE, externalId, revision, HASH("a"), HASH("b"), acceptedAt, acceptedAt, payloadKey);
}

function addMedia(site: string, sha256: string, at: string) {
  world.sqlite
    .prepare(
      `INSERT INTO ingest_media
        (site_id, source, sha256, status, attempts, first_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, 'uploaded', 0, ?, ?, ?)`,
    )
    .run(site, SOURCE, sha256, at, at, at);
}

function addBatch(options: {
  id: string;
  status: "completed" | "partial" | "failed";
  createdAt: string;
  bodyKey: string | null;
  items: number;
}) {
  const bodyHash = Buffer.from(options.id).toString("hex").padEnd(64, "0").slice(0, 64);
  world.sqlite
    .prepare(
      `INSERT INTO ingest_batches
        (id, source, site_id, customer_id, mode, body_hash, body_r2_key, body_bytes, status, counts_json,
         created_at, updated_at, completed_at, lease_owner, lease_expires_at, attempts)
       VALUES (?, ?, 'costa-demo', 'cust-a', 'replace', ?, ?, 2, ?, '{}', ?, ?, ?, NULL, NULL, 0)`,
    )
    .run(options.id, SOURCE, bodyHash, options.bodyKey, options.status, options.createdAt, options.createdAt, options.createdAt);
  for (let index = 0; index < options.items; index += 1) {
    world.sqlite
      .prepare(
        `INSERT INTO ingest_batch_items
          (batch_id, item_index, external_id, revision, outcome, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(options.id, index, `item-${index}`, options.status === "failed" ? "invalid" : "accepted", options.createdAt, options.createdAt);
  }
}

describe("ingestion retention purge", () => {
  it("selects only due rows in dry-run counts and purges them without touching live or retained evidence", async () => {
    // A live site's old evidence is kept for the life of the site.
    addRecord("costa-demo", "live-old", "2020-01-01T00:00:00.000Z", "sites/costa-demo/srv-content-platform/2020/01/live.json");
    await world.bucket.put("sites/costa-demo/srv-content-platform/2020/01/live.json", "{}");

    // Site deleted 111 days ago: evidence, events, media and payloads are due.
    world.sqlite.prepare("INSERT INTO ingest_site_deletions (site_id, customer_id, deleted_at) VALUES (?, ?, ?)").run("gone-old", "cust-a", "2026-09-01T00:00:00.000Z");
    addRecord("gone-old", "old-1", "2026-08-01T00:00:00.000Z", "sites/gone-old/srv-content-platform/2026/08/old.json");
    addEvent("gone-old", "old-1", "2026-08-01T00:00:00.000Z", "sites/gone-old/srv-content-platform/2026/08/old.json");
    addMedia("gone-old", HASH("e"), "2026-08-01T00:00:00.000Z");
    await world.bucket.put("sites/gone-old/srv-content-platform/2026/08/old.json", "{}");

    // Site deleted 20 days ago: still inside the 90-day post-deletion window.
    world.sqlite.prepare("INSERT INTO ingest_site_deletions (site_id, customer_id, deleted_at) VALUES (?, ?, ?)").run("gone-recent", "cust-a", "2026-12-01T00:00:00.000Z");
    addRecord("gone-recent", "recent-1", "2026-11-01T00:00:00.000Z", "sites/gone-recent/srv-content-platform/2026/11/recent.json");
    addEvent("gone-recent", "recent-1", "2026-11-01T00:00:00.000Z", "sites/gone-recent/srv-content-platform/2026/11/recent.json");
    addMedia("gone-recent", HASH("f"), "2026-11-01T00:00:00.000Z");
    await world.bucket.put("sites/gone-recent/srv-content-platform/2026/11/recent.json", "{}");

    // Failed/rejected raw batch: 90 days. Other batch bodies/items: 13 months.
    addBatch({ id: "ing_failed_old", status: "failed", createdAt: "2026-09-01T00:00:00.000Z", bodyKey: "sites/costa-demo/srv-content-platform/batches/ing_failed_old.json", items: 2 });
    await world.bucket.put("sites/costa-demo/srv-content-platform/batches/ing_failed_old.json", "{}");
    addBatch({ id: "ing_failed_recent", status: "failed", createdAt: "2026-11-01T00:00:00.000Z", bodyKey: "sites/costa-demo/srv-content-platform/batches/ing_failed_recent.json", items: 1 });
    await world.bucket.put("sites/costa-demo/srv-content-platform/batches/ing_failed_recent.json", "{}");
    addBatch({ id: "ing_batch_old", status: "completed", createdAt: "2025-10-01T00:00:00.000Z", bodyKey: "sites/costa-demo/srv-content-platform/batches/ing_batch_old.json", items: 2 });
    await world.bucket.put("sites/costa-demo/srv-content-platform/batches/ing_batch_old.json", "{}");
    addBatch({ id: "ing_batch_kept", status: "completed", createdAt: "2025-12-01T00:00:00.000Z", bodyKey: "sites/costa-demo/srv-content-platform/batches/ing_batch_kept.json", items: 1 });
    await world.bucket.put("sites/costa-demo/srv-content-platform/batches/ing_batch_kept.json", "{}");

    const dry = await sweepIngestRetention(world.database, { now: () => NOW, dryRun: true });
    expect(dry).toMatchObject({
      dryRun: true,
      failures: 0,
      selected: {
        deletedSites: 1,
        evidenceRecords: 1,
        evidenceEvents: 1,
        evidenceKeys: 1,
        mediaRows: 1,
        batchBodies: 1,
        batchItems: 2,
        failedBatches: 1,
        failedBatchItems: 2,
        failedBatchKeys: 1,
      },
      removed: {
        deletedSites: 0,
        evidenceRecords: 0,
        evidenceEvents: 0,
        evidenceKeys: 0,
        mediaRows: 0,
        batchBodies: 0,
        batchItems: 0,
        failedBatches: 0,
        failedBatchItems: 0,
        failedBatchKeys: 0,
      },
    });
    // Dry run leaves every row and object in place.
    expect(world.bucket.objects.has("sites/gone-old/srv-content-platform/2026/08/old.json")).toBe(true);
    expect(world.sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_records WHERE site_id = 'gone-old'").get()).toEqual({ n: 1 });

    const purged = await sweepIngestRetention(world.database, { now: () => NOW, dryRun: false });
    expect(purged.removed).toEqual(purged.selected);
    expect(purged.failures).toBe(0);

    // Deleted-site evidence is gone; recent-deletion and live-site evidence remain.
    expect(world.sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_records WHERE site_id = 'gone-old'").get()).toEqual({ n: 0 });
    expect(world.sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_events WHERE site_id = 'gone-old'").get()).toEqual({ n: 0 });
    expect(world.sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_media WHERE site_id = 'gone-old'").get()).toEqual({ n: 0 });
    expect(world.bucket.objects.has("sites/gone-old/srv-content-platform/2026/08/old.json")).toBe(false);
    expect(world.sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_records WHERE site_id = 'gone-recent'").get()).toEqual({ n: 1 });
    expect(world.sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_events WHERE site_id = 'gone-recent'").get()).toEqual({ n: 1 });
    expect(world.sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_media WHERE site_id = 'gone-recent'").get()).toEqual({ n: 1 });
    expect(world.bucket.objects.has("sites/gone-recent/srv-content-platform/2026/11/recent.json")).toBe(true);
    expect(world.sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_records WHERE site_id = 'costa-demo'").get()).toEqual({ n: 1 });
    expect(world.bucket.objects.has("sites/costa-demo/srv-content-platform/2020/01/live.json")).toBe(true);

    // Failed raw bodies are gone at 90 days; kept batches and their bodies survive.
    expect(world.sqlite.prepare("SELECT id FROM ingest_batches ORDER BY id").all()).toEqual([
      { id: "ing_batch_kept" },
      { id: "ing_failed_recent" },
    ]);
    expect(world.sqlite.prepare("SELECT batch_id, COUNT(*) AS n FROM ingest_batch_items GROUP BY batch_id ORDER BY batch_id").all()).toEqual([
      { batch_id: "ing_batch_kept", n: 1 },
      { batch_id: "ing_failed_recent", n: 1 },
    ]);
    expect(world.bucket.objects.has("sites/costa-demo/srv-content-platform/batches/ing_batch_old.json")).toBe(false);
    expect(world.bucket.objects.has("sites/costa-demo/srv-content-platform/batches/ing_failed_old.json")).toBe(false);
    expect(world.bucket.objects.has("sites/costa-demo/srv-content-platform/batches/ing_batch_kept.json")).toBe(true);
    expect(world.bucket.objects.has("sites/costa-demo/srv-content-platform/batches/ing_failed_recent.json")).toBe(true);

    // A second run selects nothing.
    const again = await sweepIngestRetention(world.database, { now: () => NOW });
    expect(again.selected).toMatchObject({ deletedSites: 0, evidenceRecords: 0, batchBodies: 0, failedBatches: 0 });
    expect(again.removed).toMatchObject({ deletedSites: 0, evidenceRecords: 0, batchBodies: 0, failedBatches: 0 });
  });
});

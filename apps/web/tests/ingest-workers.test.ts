import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cloud = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: cloud.env }),
}));

import { canonicalJson, semanticItemHash, sha256Hex } from "@/lib/ingest/canonical";
import { IngestRateLimitError, batchItemResult, dryRunBatch, reconcileBatch, runIngestBatchJob, runIngestMediaJob, submitBatch, type IngestJob } from "@/lib/ingest/runner";
import { parseBatchEnvelope } from "@/lib/ingest/schema";
import type { BatchMode } from "@/lib/ingest/types";
import { readBatch, readBatchItems, readMediaRow } from "@/lib/ingest/store";
import {
  baseFacts,
  baseItem,
  constructionEntry,
  createWorld,
  envelope,
  mediaEntry,
  PROVENANCE_PUBLIC,
  PROVENANCE_SHARED,
  type IngestTestWorld,
} from "./fixtures/ingest-fixtures";
import { readSiteById } from "@/lib/sites";
import { insertRecord } from "@/lib/ingest/store";

const START = Date.parse("2026-12-21T12:00:00Z");
let world: IngestTestWorld;
let nowMs: number;
let clockBackup: NodeJS.ProcessEnv;
let mediaBytes: Map<string, Uint8Array>;
let fetchedUrls: string[];

function bytesOf(label: string): Uint8Array {
  return new TextEncoder().encode(`fixture-image:${label}`);
}

async function addMedia(label: string, overrides: Record<string, unknown> = {}) {
  const bytes = bytesOf(label);
  const sha = await sha256Hex(bytes);
  mediaBytes.set(sha, bytes);
  return mediaEntry(sha, overrides);
}

function mediaFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchedUrls.push(url);
    const entry = [...mediaBytes.entries()].find(([sha]) => url.includes(sha.slice(0, 8)));
    if (!entry) return new Response("not found", { status: 404 });
    const [sha, bytes] = entry;
    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: { "content-type": sha ? (url.endsWith(".jpg") ? "image/jpeg" : "image/webp") : "image/webp" },
    });
  }) as typeof fetch;
}

async function submit(mode: BatchMode, items: unknown[], options: { dryRun?: boolean; advanceMs?: number; extra?: Record<string, unknown> } = {}) {
  nowMs += options.advanceMs ?? 0;
  const body = envelope(mode, items, options.extra);
  const rawText = JSON.stringify(body);
  const bodyHash = await sha256Hex(canonicalJson(body));
  const site = (await readSiteById(world.database, world.siteId))!;
  const jobs: IngestJob[] = [];
  const result = await submitBatch({
    database: world.database,
    source: world.source,
    site,
    envelope: parseBatchEnvelope(body),
    rawText,
    bodyHash,
    bodyBytes: new TextEncoder().encode(rawText).byteLength,
    dryRunQuery: options.dryRun === true,
    deps: {
      now: () => nowMs,
      enqueue: async (job) => {
        jobs.push(job);
      },
    },
  });
  return { ...result, jobs, bodyHash };
}

async function runBatch(batchId: string) {
  const jobs: IngestJob[] = [];
  await runIngestBatchJob(world.database, batchId, {
    now: () => nowMs,
    caller: async () => world.siteMcp.call,
    enqueue: async (job) => {
      jobs.push(job);
    },
  });
  return jobs;
}

async function runMedia(job: Extract<IngestJob, { kind: "ingest-media" }>, options: { advanceMs?: number; fetchImpl?: typeof fetch } = {}) {
  nowMs += options.advanceMs ?? 0;
  const follow: IngestJob[] = [];
  await runIngestMediaJob(world.database, job, {
    now: () => nowMs,
    caller: async () => world.siteMcp.call,
    enqueue: async (next) => {
      follow.push(next);
    },
    fetch: options.fetchImpl ?? mediaFetch(),
  });
  return follow;
}

beforeEach(async () => {
  clockBackup = { ...process.env };
  world = await createWorld();
  cloud.env = {
    INGEST_EVIDENCE: world.bucket,
    CLOUDFLARE_ACCOUNT_ID: "account-fixture",
    CLOUDFLARE_SITES_TOKEN: "r2-token-fixture",
  };
  nowMs = START;
  mediaBytes = new Map();
  fetchedUrls = [];
});

afterEach(() => {
  process.env = clockBackup;
});

describe("ingestion batch worker", () => {
  it("writes a bilingual listing through the site MCP, stores dated evidence and attaches media", async () => {
    const photo = await addMedia("jade-showroom", { category: "showroom", order: 0 });
    const work = await addMedia("jade-obra", {
      category: "construction",
      mime: "image/jpeg",
      captured_at: "2026-12-16T16:00:00Z",
      captured_at_basis: "source_modified",
      caption: { en: "Construction, December 2026", es: "Obra, diciembre de 2026" },
      alt: { en: "Jade under construction", es: "Jade en construcción" },
      usage_provenance: PROVENANCE_PUBLIC,
    });
    const item = baseItem({
      media: [photo],
      coverIndex: 0,
      constructionUpdates: [{ ...work }],
    });
    const posted = await submit("replace", [item]);
    expect(posted.status).toBe(202);
    expect(posted.body).toMatchObject({ siteId: "costa-demo", source: "srv-content-platform", mode: "replace", status: "queued", counts: { received: 1 } });
    expect(posted.jobs).toEqual([{ kind: "ingest-batch", siteId: "costa-demo", batchId: posted.body.batchId }]);
    expect(world.bucket.objects.has(`sites/costa-demo/srv-content-platform/batches/${String(posted.body.batchId)}.json`)).toBe(true);

    const mediaJobs = await runBatch(String(posted.body.batchId));
    expect(mediaJobs).toHaveLength(1);
    expect(mediaJobs[0]).toMatchObject({ kind: "ingest-media", siteId: "costa-demo", externalId: "jade", itemIndex: 0, revision: 1 });

    const rows = world.siteMcp.listingsFor("jade");
    expect(rows.map((row) => row.locale).sort()).toEqual(["en", "es"]);
    expect(new Set(rows.map((row) => row.translationGroup)).size).toBe(1);
    const en = world.siteMcp.listing("jade", "en")!;
    const es = world.siteMcp.listing("jade", "es")!;
    expect(en.data).toMatchObject({
      source: "srv-content-platform",
      source_id: "jade",
      town_slug: "tulum",
      neighbourhood_slug: "aldea-zama",
      place_id: null,
      location_precision: "place",
      price_from: 250000,
      price_to: 420000,
      price_sheet_date_min: "2026-11-30",
      price_sheet_date_max: "2026-12-15",
      price_sheet_date: "2026-12-15",
      price_date_basis: "printed",
      availability: "available",
      delivery_status: "under_construction",
      withdrawn: false,
      title: "Jade",
      summary: "Condos in Aldea Zama",
      gallery: [],
      cover: null,
      construction_updates: null,
    });
    expect(es.data).toMatchObject({ title: "Jade", summary: "Condos en Aldea Zama" });
    expect(en.data.unit_types).toBe("1, 2 & 3 Bedrooms");
    expect(es.data.unit_types).toBe("1, 2 & 3 Bedrooms");
    // price_sheet_date_max (Dec 15) beats the source_modified construction date (Dec 16 is later -> advances).
    // Both are calendar dates: last_activity_at carries the date only.
    expect(en.data.last_activity_at).toBe("2026-12-16");

    let batch = (await readBatch(world.database, String(posted.body.batchId)))!;
    expect(batch.status).toBe("completed");
    let items = await readBatchItems(world.database, String(posted.body.batchId));
    expect(items[0]).toMatchObject({ outcome: "accepted", written_revision: 1 });
    expect(JSON.parse(items[0]!.media_json!)).toMatchObject({ status: "pending" });
    let counts = JSON.parse(batch.counts_json) as Record<string, unknown>;
    expect(counts).toMatchObject({ received: 1, accepted: 1, media_pending: 1, coverage: { listings: 1, withCover: 0, awaitingPhotos: 1 } });

    const [mediaJob] = mediaJobs as [Extract<IngestJob, { kind: "ingest-media" }>];
    const follow = await runMedia(mediaJob);
    expect(follow).toEqual([]);
    expect(fetchedUrls).toHaveLength(2);
    expect(world.siteMcp.media.size).toBe(2);

    const attachedEn = world.siteMcp.listing("jade", "en")!;
    expect(attachedEn.data.gallery).toHaveLength(1);
    const gallery = (attachedEn.data.gallery as Record<string, unknown>[])[0]!;
    expect(gallery).toMatchObject({
      caption: "Facade",
      alt: "Jade facade",
      source_page: "https://evidence.example/permalink/jade/facade-2025-08",
      captured_at_basis: "camera",
      content_hash: photo.sha256,
      category: "showroom",
      is_real_estate: true,
      score: 0.94,
      rank: 1,
    });
    expect(typeof gallery.usage_provenance).toBe("string");
    expect(JSON.parse(String(gallery.usage_provenance))).toEqual(PROVENANCE_SHARED);
    expect(attachedEn.data.cover).toMatchObject({ provider: "local", mimeType: "image/webp" });
    expect(attachedEn.data.cover_meta).toMatchObject({
      source_page: "https://evidence.example/permalink/jade/facade-2025-08",
      captured_at_basis: "camera",
      usage_provenance: PROVENANCE_SHARED,
      content_hash: photo.sha256,
      category: "showroom",
      alt: { en: "Jade facade", es: "Fachada de Jade" },
    });
    const construction = (attachedEn.data.construction_updates as Record<string, unknown>[])[0]!;
    expect(construction).toMatchObject({
      category: "construction",
      captured_at: "2026-12-16T16:00:00Z",
      captured_at_basis: "source_modified",
      caption: { en: "Construction, December 2026", es: "Obra, diciembre de 2026" },
      alt: { en: "Jade under construction", es: "Jade en construcción" },
      usage_provenance: expect.objectContaining({ basis: "developer_public" }),
    });
    expect((attachedEn.data.gallery as Record<string, unknown>[]).some((entry) => entry.category === "construction")).toBe(false);

    batch = (await readBatch(world.database, String(posted.body.batchId)))!;
    items = await readBatchItems(world.database, String(posted.body.batchId));
    expect(JSON.parse(items[0]!.media_json!).status).toBe("complete");
    const coverage = JSON.parse(batch.counts_json).coverage;
    expect(coverage).toEqual({
      listings: 1,
      withCover: 1,
      awaitingPhotos: 0,
      unknownPlaceId: 0,
      locationDowngrade: 0,
      fieldClearedOnAdopt: 0,
      withCoverByBasis: {
        usage: { developer_public: 0, developer_shared: 1, licensed: 0, own: 0 },
        capturedAt: { camera: 1, source_modified: 0, first_seen: 0 },
      },
    });
    expect(batch.status).toBe("completed");

    // Evidence: raw batch, accepted revision JSON and the record/event rows.
    const raw = world.bucket.json(`sites/costa-demo/srv-content-platform/batches/${String(posted.body.batchId)}.json`);
    expect(raw).toMatchObject({ mode: "replace" });
    const semanticHash = await semanticItemHash(item);
    const evidence = world.bucket.json(`sites/costa-demo/srv-content-platform/2026/12/${semanticHash}.json`) as Record<string, unknown>;
    expect(evidence).toMatchObject({ externalId: "jade", revision: 1, semanticHash, withdrawn: false });
    const record = await world.database
      .prepare("SELECT * FROM ingest_records WHERE site_id = 'costa-demo' AND source = 'srv-content-platform' AND external_id = 'jade'")
      .first<Record<string, unknown>>();
    expect(record).toMatchObject({ revision: 1, withdrawn: 0, payload_r2_key: `sites/costa-demo/srv-content-platform/2026/12/${semanticHash}.json` });
    const events = await world.database.prepare("SELECT event FROM ingest_events WHERE external_id = 'jade'").all<{ event: string }>();
    expect(events.results?.map((event) => event.event)).toEqual(["accepted"]);

    // A second listing referencing the same bytes: no second fetch/upload, gallery attached immediately.
    const beforeCalls = world.siteMcp.calls.filter((call) => call.name === "media_upload").length;
    nowMs += 2 * 60 * 60 * 1000;
    const second = await submit("replace", [
      baseItem({ externalId: "jade-two", media: [photo], coverIndex: 0 }),
    ]);
    const secondJobs = await runBatch(String(second.body.batchId));
    expect(secondJobs).toEqual([]);
    expect(world.siteMcp.calls.filter((call) => call.name === "media_upload").length).toBe(beforeCalls);
    expect(fetchedUrls).toHaveLength(2);
    expect(world.siteMcp.listing("jade-two", "en")!.data.gallery).toHaveLength(1);
    const secondItems = await readBatchItems(world.database, String(second.body.batchId));
    expect(JSON.parse(secondItems[0]!.media_json!)).toMatchObject({ status: "complete", results: [{ outcome: "already_present" }] });
  });

  it("replays a batch idempotently and enforces the rolling drip rate", async () => {
    const item = baseItem();
    const first = await submit("replace", [item]);
    expect(first.status).toBe(202);
    const replay = await submit("replace", [item]);
    expect(replay.status).toBe(200);
    expect(replay.body.batchId).toBe(first.body.batchId);
    expect(replay.jobs).toEqual([]);
    await expect(submit("replace", [baseItem({ externalId: "other" })])).rejects.toBeInstanceOf(IngestRateLimitError);
    const later = await submit("replace", [baseItem({ externalId: "other" })], { advanceMs: 60 * 60 * 1000 + 1000 });
    expect(later.status).toBe(202);
  });

  it("answers malformed/unknown items per item and records a partial batch without writing invalid items", async () => {
    const posted = await submit("replace", [
      baseItem({ externalId: "good" }),
      baseItem({ externalId: "bad-unknown", bogus: true }),
      baseItem({ externalId: "bad-avail", facts: baseFacts({ availability: "reserved" }) }),
    ]);
    const jobs = await runBatch(String(posted.body.batchId));
    expect(jobs).toEqual([]);
    const items = await readBatchItems(world.database, String(posted.body.batchId));
    expect(items.map((item) => [item.external_id, item.outcome])).toEqual([
      ["good", "accepted"],
      ["bad-unknown", "invalid"],
      ["bad-avail", "invalid"],
    ]);
    expect(world.siteMcp.listingsFor("bad-unknown")).toHaveLength(0);
    expect(world.siteMcp.listingsFor("bad-avail")).toHaveLength(0);
    const batch = (await readBatch(world.database, String(posted.body.batchId)))!;
    expect(batch.status).toBe("partial");
    expect(JSON.parse(batch.counts_json)).toMatchObject({ received: 3, accepted: 1, invalid: 2 });
  });

  it("applies patch semantics (absent unchanged, null clears, media [] clears) and revision rules", async () => {
    const posted = await submit("replace", [baseItem()]);
    await runBatch(String(posted.body.batchId));

    nowMs += 2 * 60 * 60 * 1000;
    const patch = await submit("patch", [
      {
        externalId: "jade",
        revision: 2,
        facts: { developer: null, price: { to: null, currency: "MXN" } },
        copy: { en: { summary: null } },
      },
    ]);
    await runBatch(String(patch.body.batchId));
    let row = world.siteMcp.listing("jade", "en")!;
    expect(row.data.developer).toBeNull();
    expect(row.data.price_from).toBe(250000);
    expect(row.data.price_to).toBeNull();
    expect(row.data.currency).toBe("MXN");
    expect(row.data.summary).toBeNull();
    expect(row.data.title).toBe("Jade");
    expect(world.siteMcp.listing("jade", "es")!.data.summary).toBe("Condos en Aldea Zama");

    // Same revision + same hash is a noop (no MCP write); same revision + different hash is conflict.
    nowMs += 2 * 60 * 60 * 1000;
    const patch2 = await submit("patch", [{ externalId: "jade", revision: 2, facts: { developer: null, price: { to: null, currency: "MXN" } }, copy: { en: { summary: null } } }], { extra: { sentAt: "2026-12-21T20:00:00Z" } });
    const writesBefore = world.siteMcp.calls.filter((call) => call.name === "content_update").length;
    const noopJobs = await runBatch(String(patch2.body.batchId));
    expect(noopJobs).toEqual([]);
    expect(world.siteMcp.calls.filter((call) => call.name === "content_update").length).toBe(writesBefore);
    const noopItem = (await readBatchItems(world.database, String(patch2.body.batchId)))[0]!;
    expect(noopItem.outcome).toBe("noop");

    nowMs += 2 * 60 * 60 * 1000;
    const conflict = await submit("patch", [{ externalId: "jade", revision: 2, facts: { developer: "Someone Else" } }]);
    await runBatch(String(conflict.body.batchId));
    const conflictItem = (await readBatchItems(world.database, String(conflict.body.batchId)))[0]!;
    expect(conflictItem).toMatchObject({ outcome: "conflict", current_revision: 2 });
    expect(world.siteMcp.listing("jade", "en")!.data.developer).toBeNull();

    // Older revision is stale and carries the current revision; a higher revision accepts.
    nowMs += 2 * 60 * 60 * 1000;
    const stale = await submit("patch", [{ externalId: "jade", revision: 1, facts: { developer: "Old" } }]);
    await runBatch(String(stale.body.batchId));
    expect((await readBatchItems(world.database, String(stale.body.batchId)))[0]).toMatchObject({ outcome: "stale", current_revision: 2 });

    nowMs += 2 * 60 * 60 * 1000;
    const next = await submit("patch", [{ externalId: "jade", revision: 3, media: [], coverIndex: null }]);
    await runBatch(String(next.body.batchId));
    expect((await readBatchItems(world.database, String(next.body.batchId)))[0]!.outcome).toBe("accepted");
    row = world.siteMcp.listing("jade", "en")!;
    expect(row.data.gallery).toEqual([]);
    expect(row.data.cover).toBeNull();

    // Events remember the overwrite.
    const events = await world.database.prepare("SELECT revision, event, detail_json FROM ingest_events WHERE external_id = 'jade' ORDER BY revision").all<{ revision: number; event: string; detail_json: string | null }>();
    expect(events.results?.map((event) => event.event)).toEqual(["accepted", "overwritten", "overwritten"]);
    expect(JSON.parse(events.results![1]!.detail_json!)).toMatchObject({ previousRevision: 1, overwrittenFields: expect.arrayContaining(["facts.developer", "copy.en.summary"]) });
  });

  it("handles tombstone withdrawal, verified replacement, replay, stale and restore", async () => {
    const posted = await submit("replace", [
      baseItem({ facts: baseFacts({ placeId: "place-tulum-01" }) }),
      baseItem({ externalId: "replacement" }),
    ]);
    await runBatch(String(posted.body.batchId));

    nowMs += 2 * 60 * 60 * 1000;
    const withdraw = await submit("replace", [{ externalId: "jade", revision: 5, withdrawn: true, replacementSourceId: "missing" }]);
    await runBatch(String(withdraw.body.batchId));
    let row = world.siteMcp.listing("jade", "en")!;
    expect(row.data.withdrawn).toBe(true);
    expect(row.data.replacement_source_id).toBeNull();
    expect(typeof row.data.withdrawn_at).toBe("string");
    // Withdrawal is a merge: every stored field survives, town_slug above all, so the 410
    // keeps its town link (and the metadata keeps place_id/availability).
    expect(row.data).toMatchObject({
      town_slug: "tulum",
      neighbourhood_slug: "aldea-zama",
      place_id: "place-tulum-01",
      availability: "available",
      title: "Jade",
      summary: "Condos in Aldea Zama",
      price_sheet_date_max: "2026-12-15",
    });
    const tombstoneWrite = world.siteMcp.calls.filter((call) => call.name === "content_update").at(-2);
    expect(tombstoneWrite?.args.data).toMatchObject({
      withdrawn: true,
      withdrawn_at: expect.any(String),
      availability: "available",
      replacement_source_id: null,
      town_slug: "tulum",
      place_id: "place-tulum-01",
      title: "Jade",
      summary: "Condos in Aldea Zama",
    });
    expect(world.siteMcp.listing("jade", "es")!.data).toMatchObject({
      withdrawn: true,
      town_slug: "tulum",
      title: "Jade",
      summary: "Condos en Aldea Zama",
    });
    expect(world.siteMcp.listing("jade", "es")!.data.withdrawn_at).toEqual(expect.any(String));
    expect((await readBatchItems(world.database, String(withdraw.body.batchId)))[0]!.outcome).toBe("withdrawn");
    const record = await world.database.prepare("SELECT withdrawn, withdrawn_at, replacement_source_id FROM ingest_records WHERE site_id='costa-demo' AND source='srv-content-platform' AND external_id='jade' AND revision=5").first<Record<string, unknown>>();
    expect(record).toMatchObject({ withdrawn: 1, replacement_source_id: null });

    // Replay of the withdrawal at the same revision is a noop; stale withdraw does not change state.
    const replay = await submit("replace", [{ externalId: "jade", revision: 5, withdrawn: true, replacementSourceId: "missing" }], { advanceMs: 2 * 60 * 60 * 1000, extra: { sentAt: "2026-12-21T14:30:00Z" } });
    expect(replay.status).toBe(202);
    const replayJobs = await runBatch(String(replay.body.batchId));
    expect(replayJobs).toEqual([]);
    expect((await readBatchItems(world.database, String(replay.body.batchId)))[0]!.outcome).toBe("noop");

    nowMs += 2 * 60 * 60 * 1000;
    const staleWithdraw = await submit("replace", [{ externalId: "jade", revision: 4, withdrawn: true }]);
    await runBatch(String(staleWithdraw.body.batchId));
    expect((await readBatchItems(world.database, String(staleWithdraw.body.batchId)))[0]!.outcome).toBe("stale");

    // Restore with a higher revision and a verified active replacement.
    nowMs += 2 * 60 * 60 * 1000;
    const restore = await submit("replace", [baseItem({ revision: 6, replacementSourceId: "replacement" })]);
    await runBatch(String(restore.body.batchId));
    expect((await readBatchItems(world.database, String(restore.body.batchId)))[0]!.outcome).toBe("accepted");
    row = world.siteMcp.listing("jade", "en")!;
    expect(row.data.withdrawn).toBe(false);
    expect(row.data.withdrawn_at).toBeNull();
    expect(row.data.replacement_source_id).toBe("replacement");
    const events = await world.database.prepare("SELECT event FROM ingest_events WHERE external_id='jade' ORDER BY revision").all<{ event: string }>();
    expect(events.results?.map((event) => event.event)).toContain("withdrawn");
    expect(events.results?.at(-1)?.event).toBe("restored");
  });

  it("does not let a first_seen construction update or updatedFromSourceAt advance last_activity_at", async () => {
    const photo = await addMedia("freshness", { category: "showroom" });
    const seenOnly = constructionEntry(photo.sha256, { captured_at: "2026-12-30T00:00:00Z", captured_at_basis: "first_seen", url: "https://static.casamigo.net/seen.jpg", mime: "image/jpeg" });
    const posted = await submit("replace", [
      baseItem({
        facts: baseFacts({ price: { ...(baseFacts().price as Record<string, unknown>), sheetDateMax: "2026-12-15" }, updatedFromSourceAt: "2026-12-31T00:00:00Z" }),
        constructionUpdates: [seenOnly],
      }),
    ]);
    await runBatch(String(posted.body.batchId));
    const row = world.siteMcp.listing("jade", "en")!;
    expect(row.data.last_activity_at).toBe("2026-12-15");
  });

  it("accepts unknown place_id with an unknown_place_id warning in receipts/run results and counts it in coverage", async () => {
    await world.siteMcp.call("content_create", {
      collection: "places",
      slug: "tulum",
      locale: "en",
      status: "published",
      data: { title: "Tulum", town_slug: "tulum", facts: { placeId: "place-tulum-01" } },
    });
    const known = baseItem({ externalId: "known-place", facts: baseFacts({ placeId: "place-tulum-01" }) });
    const unknown = baseItem({ externalId: "unknown-place", facts: baseFacts({ placeId: "place-missing-01" }) });
    const site = (await readSiteById(world.database, world.siteId))!;
    const body = envelope("replace", [known, unknown]);
    const receipts = await dryRunBatch(
      world.database,
      world.source,
      site,
      { mode: "replace", items: body.items as unknown[], sentAt: String(body.sentAt) },
      await sha256Hex(canonicalJson(body)),
      { caller: async () => world.siteMcp.call },
    );
    const receiptItems = receipts.items as Record<string, unknown>[];
    expect(receiptItems[0]).toMatchObject({ externalId: "known-place", outcome: "accepted", warnings: [] });
    expect(receiptItems[1]).toMatchObject({ externalId: "unknown-place", outcome: "accepted", warnings: ["unknown_place_id"] });

    const posted = await submit("replace", [known, unknown]);
    await runBatch(String(posted.body.batchId));
    const rows = await readBatchItems(world.database, String(posted.body.batchId));
    expect(batchItemResult(rows[0]!)).toMatchObject({ externalId: "known-place", outcome: "accepted", warnings: [] });
    expect(batchItemResult(rows[1]!)).toMatchObject({ externalId: "unknown-place", outcome: "accepted", warnings: ["unknown_place_id"] });
    const batch = (await readBatch(world.database, String(posted.body.batchId)))!;
    expect(JSON.parse(batch.counts_json)).toMatchObject({ accepted: 2, coverage: { listings: 2, unknownPlaceId: 1 } });
    // Any place_id is still written verbatim when accepted; no published places row is required.
    expect(world.siteMcp.listing("unknown-place", "en")!.data.place_id).toBe("place-missing-01");
  });

  it("adopts legacy rows in place, records adopted_legacy_row evidence/event, and reports another source as a per-item conflict", async () => {
    const legacyEn = (await world.siteMcp.call("content_create", {
      collection: "listings",
      slug: "legacy-one",
      locale: "en",
      status: "published",
      data: { title: "Old One", source_id: "legacy-one", town_slug: "tulum", town: "Old Town", memo: "old memo", amenities: ["pool"], withdrawn: false },
    })) as { item: { id: string; translationGroup: string } };
    const legacyEs = (await world.siteMcp.call("content_create", {
      collection: "listings",
      slug: "legacy-one",
      locale: "es",
      status: "published",
      translationOf: legacyEn.item.id,
      data: { title: "Old One ES", source_id: "legacy-one", town_slug: "tulum", memo: "old memo es", withdrawn: false },
    })) as { item: { id: string; translationGroup: string } };
    const owned = (await world.siteMcp.call("content_create", {
      collection: "listings",
      slug: "owned-elsewhere",
      locale: "en",
      status: "published",
      data: { title: "Owned Elsewhere", source: "other-source", source_id: "owned-elsewhere", town_slug: "tulum", withdrawn: false },
    })) as { item: { id: string } };
    const group = legacyEn.item.translationGroup;
    expect(legacyEs.item.translationGroup).toBe(group);

    const adoptedItem = baseItem({
      externalId: "legacy-one",
      copy: {
        en: { title: "Legacy One", summary: "EN summary", brief: null, notices: null },
        es: { title: "Legacy One ES", summary: "ES summary", brief: null, notices: null },
      },
    });
    const conflictItem = baseItem({ externalId: "owned-elsewhere" });
    const site = (await readSiteById(world.database, world.siteId))!;
    const dryBody = envelope("replace", [adoptedItem, conflictItem]);
    const dryReceipts = (await dryRunBatch(world.database, world.source, site, { mode: "replace", items: dryBody.items as unknown[], sentAt: String(dryBody.sentAt) }, await sha256Hex(canonicalJson(dryBody)), { caller: async () => world.siteMcp.call })).items as Record<string, unknown>[];
    expect(dryReceipts[0]).toMatchObject({
      externalId: "legacy-one",
      outcome: "accepted",
      warnings: ["field_cleared_on_adopt:amenities,memo,town"],
    });
    expect(dryReceipts[1]).toMatchObject({ externalId: "owned-elsewhere", outcome: "conflict", reason: "other_source_conflict" });

    const posted = await submit("replace", [adoptedItem, conflictItem]);
    await runBatch(String(posted.body.batchId));
    const rows = await readBatchItems(world.database, String(posted.body.batchId));
    expect(batchItemResult(rows[0]!)).toMatchObject({
      externalId: "legacy-one",
      outcome: "accepted",
      warnings: ["field_cleared_on_adopt:amenities,memo,town"],
    });
    expect(batchItemResult(rows[1]!)).toMatchObject({ externalId: "owned-elsewhere", outcome: "conflict", reason: "other_source_conflict" });

    // Same ids, slugs, translation_group and row count; legacy fields cleared by replace.
    const legacyRows = world.siteMcp.listingsFor("legacy-one");
    expect(legacyRows).toHaveLength(2);
    const enRow = world.siteMcp.items.get(legacyEn.item.id)!;
    const esRow = world.siteMcp.items.get(legacyEs.item.id)!;
    expect(enRow).toMatchObject({ id: legacyEn.item.id, slug: "legacy-one", translationGroup: group });
    expect(esRow).toMatchObject({ id: legacyEs.item.id, slug: "legacy-one", translationGroup: group });
    expect(enRow.data).toMatchObject({ source: "srv-content-platform", source_id: "legacy-one", title: "Legacy One", town: null, memo: null, amenities: null });
    expect(esRow.data).toMatchObject({ source: "srv-content-platform", source_id: "legacy-one", title: "Legacy One ES", town: null, memo: null });

    // The other source's row is untouched and no duplicate was created.
    expect(world.siteMcp.listingsFor("owned-elsewhere")).toHaveLength(1);
    expect(world.siteMcp.items.get(owned.item.id)!.data).toMatchObject({ source: "other-source", source_id: "owned-elsewhere", title: "Owned Elsewhere" });

    // Evidence object and event detail record adopted_legacy_row with the before-snapshot.
    const record = await world.database
      .prepare("SELECT cms_json, payload_r2_key FROM ingest_records WHERE site_id='costa-demo' AND external_id='legacy-one' AND revision=1")
      .first<{ cms_json: string; payload_r2_key: string }>();
    expect(record).toBeTruthy();
    expect(JSON.parse(record!.cms_json)).toMatchObject({ listingId: legacyEn.item.id, rows: { en: legacyEn.item.id, es: legacyEs.item.id } });
    const evidence = world.bucket.json(record!.payload_r2_key) as { adopted_legacy_row: Record<string, Record<string, unknown>> };
    expect(evidence.adopted_legacy_row.en).toMatchObject({
      mode: "replace",
      cleared_fields: expect.arrayContaining(["memo", "amenities", "town"]),
      before: {
        id: legacyEn.item.id,
        slug: "legacy-one",
        locale: "en",
        translation_group: group,
        source: null,
        source_id: "legacy-one",
        data: expect.objectContaining({ memo: "old memo", amenities: ["pool"], town: "Old Town", source_id: "legacy-one", withdrawn: false }),
      },
    });
    expect(evidence.adopted_legacy_row.es).toMatchObject({
      before: { id: legacyEs.item.id, slug: "legacy-one", locale: "es", translation_group: group, source: null },
    });
    const eventRow = await world.database
      .prepare("SELECT event, detail_json FROM ingest_events WHERE site_id='costa-demo' AND external_id='legacy-one' AND revision=1")
      .first<{ event: string; detail_json: string }>();
    expect(eventRow?.event).toBe("accepted");
    const detail = JSON.parse(eventRow!.detail_json) as { adopted_legacy_row: { en: { before: { id: string } } } };
    expect(detail.adopted_legacy_row.en.before).toMatchObject({ id: legacyEn.item.id, slug: "legacy-one", translation_group: group, source: null });

    // The batch counts the conflict per item and the adoption warning in run status.
    const batch = (await readBatch(world.database, String(posted.body.batchId)))!;
    expect(JSON.parse(batch.counts_json)).toMatchObject({
      accepted: 1,
      conflict: 1,
      coverage: { fieldClearedOnAdopt: 1, locationDowngrade: 0 },
    });
  });

  it("warns location_downgrade and field_cleared_on_adopt on adoption in dry run and live, and counts both in run status", async () => {
    const legacyData = {
      source_id: "downgrade-demo",
      town_slug: "tulum",
      town: "Legacy Town",
      neighbourhood: "Old Barrio",
      lat: 20.178634,
      lng: -87.4721675,
      location_precision: "exact",
      memo: "old memo",
      rating: "A",
      amenities: ["pool"],
      withdrawn: false,
    };
    const legacyEn = (await world.siteMcp.call("content_create", {
      collection: "listings",
      slug: "downgrade-demo",
      locale: "en",
      status: "published",
      data: { title: "Old Downgrade EN", summary: "Old summary EN", ...legacyData },
    })) as { item: { id: string } };
    const legacyEs = (await world.siteMcp.call("content_create", {
      collection: "listings",
      slug: "downgrade-demo",
      locale: "es",
      status: "published",
      translationOf: legacyEn.item.id,
      data: { title: "Old Downgrade ES", summary: "Old summary ES", ...legacyData },
    })) as { item: { id: string } };

    const downgradeFacts = baseFacts({ locationPrecision: "none", lat: null, lng: null });
    const copy = {
      en: { title: "New Downgrade EN", summary: "Old summary EN", brief: null, notices: null },
      es: { title: "New Downgrade ES", summary: "Old summary ES", brief: null, notices: null },
    };
    const expected = ["location_downgrade", "field_cleared_on_adopt:amenities,lat,lng,memo,neighbourhood,rating,town"];
    const item = baseItem({ externalId: "downgrade-demo", facts: downgradeFacts, copy });

    const site = (await readSiteById(world.database, world.siteId))!;
    const dryBody = envelope("replace", [item]);
    const dryReceipts = (await dryRunBatch(
      world.database,
      world.source,
      site,
      { mode: "replace", items: dryBody.items as unknown[], sentAt: String(dryBody.sentAt) },
      await sha256Hex(canonicalJson(dryBody)),
      { caller: async () => world.siteMcp.call },
    )).items as Record<string, unknown>[];
    expect(dryReceipts[0]).toMatchObject({ externalId: "downgrade-demo", outcome: "accepted", warnings: expected });
    // Dry run is advisory only and leaves the legacy rows untouched.
    expect(world.siteMcp.items.get(legacyEn.item.id)!.data.lat).toBe(20.178634);
    expect(world.siteMcp.items.get(legacyEn.item.id)!.data.source).toBeUndefined();

    const posted = await submit("replace", [item]);
    await runBatch(String(posted.body.batchId));
    const rows = await readBatchItems(world.database, String(posted.body.batchId));
    expect(batchItemResult(rows[0]!)).toMatchObject({ externalId: "downgrade-demo", outcome: "accepted", warnings: expected });
    expect(rows[0]!.warnings_json).toBe(JSON.stringify(expected));

    // Warnings are non-blocking: replace semantics still applied.
    const after = world.siteMcp.items.get(legacyEn.item.id)!;
    expect(after.data).toMatchObject({
      source: "srv-content-platform",
      source_id: "downgrade-demo",
      location_precision: "none",
      lat: null,
      lng: null,
      town: null,
      neighbourhood: null,
      memo: null,
      rating: null,
      amenities: null,
    });
    expect(world.siteMcp.items.get(legacyEs.item.id)!.data).toMatchObject({ lat: null, lng: null, location_precision: "none" });
    const batch = (await readBatch(world.database, String(posted.body.batchId)))!;
    expect(JSON.parse(batch.counts_json)).toMatchObject({
      accepted: 1,
      coverage: { listings: 1, locationDowngrade: 1, fieldClearedOnAdopt: 1, unknownPlaceId: 0 },
    });
  });

  it("warns location_downgrade (not field_cleared_on_adopt) when replacing an ingested row clears its coordinates", async () => {
    const first = await submit("replace", [baseItem({ externalId: "replace-downgrade", facts: baseFacts({ placeId: null }) })]);
    await runBatch(String(first.body.batchId));
    expect(world.siteMcp.listing("replace-downgrade", "en")!.data.lat).toBe(20.2114);

    const downgrade = baseItem({
      externalId: "replace-downgrade",
      revision: 2,
      facts: baseFacts({ placeId: null, locationPrecision: "none", lat: null, lng: null }),
    });
    const site = (await readSiteById(world.database, world.siteId))!;
    const dryBody = envelope("replace", [downgrade]);
    const dryReceipts = (await dryRunBatch(
      world.database,
      world.source,
      site,
      { mode: "replace", items: dryBody.items as unknown[], sentAt: String(dryBody.sentAt) },
      await sha256Hex(canonicalJson(dryBody)),
      { caller: async () => world.siteMcp.call },
    )).items as Record<string, unknown>[];
    expect(dryReceipts[0]).toMatchObject({ externalId: "replace-downgrade", outcome: "accepted", warnings: ["location_downgrade"] });

    const posted = await submit("replace", [downgrade], { advanceMs: 2 * 60 * 60 * 1000 });
    await runBatch(String(posted.body.batchId));
    const rows = await readBatchItems(world.database, String(posted.body.batchId));
    expect(batchItemResult(rows[0]!)).toMatchObject({ outcome: "accepted", warnings: ["location_downgrade"] });
    const after = world.siteMcp.listing("replace-downgrade", "en")!;
    expect(after.data).toMatchObject({ location_precision: "none", lat: null, lng: null });
    const batch = (await readBatch(world.database, String(posted.body.batchId)))!;
    expect(JSON.parse(batch.counts_json)).toMatchObject({
      accepted: 1,
      coverage: { locationDowngrade: 1, fieldClearedOnAdopt: 0 },
    });
  });
});

describe("ingestion dry run and reconcile", () => {
  it("returns per-item receipts and writes nothing, fetching no media and consuming no rate", async () => {
    const beforeBucket = world.bucket.objects.size;
    const photo = await addMedia("dry");
    const site = (await readSiteById(world.database, world.siteId))!;
    const body = envelope("replace", [baseItem({ media: [photo] }), baseItem({ externalId: "bad", facts: baseFacts({ availability: "sold" }) })]);
    const receipts = await dryRunBatch(world.database, world.source, site, { mode: "replace", items: body.items as unknown[], sentAt: String(body.sentAt) }, await sha256Hex(canonicalJson(body)));
    const items = receipts.items as Record<string, unknown>[];
    expect(items[0]).toMatchObject({ externalId: "jade", outcome: "accepted", wouldWriteRevision: 1 });
    expect((items[0]!.media as Record<string, unknown>[])[0]).toMatchObject({ outcome: "accepted" });
    expect(items[1]).toMatchObject({ externalId: "bad", outcome: "invalid", reason: "invalid_listing_availability" });
    expect(world.bucket.objects.size).toBe(beforeBucket);
    expect(fetchedUrls).toEqual([]);
    expect(await readBatch(world.database, "anything")).toBeNull();
    expect((await world.database.prepare("SELECT COUNT(*) AS n FROM ingest_batches").first<{ n: number }>())?.n).toBe(0);
    expect((await world.database.prepare("SELECT COUNT(*) AS n FROM ingest_records").first<{ n: number }>())?.n).toBe(0);
  });

  it("reports reconcile missing/stale/ahead/extra/matching without writes or media fetches", async () => {
    const posted = await submit("replace", [baseItem({ externalId: "jade", revision: 2 }), baseItem({ externalId: "extra", revision: 1 })]);
    await runBatch(String(posted.body.batchId));
    const site = (await readSiteById(world.database, world.siteId))!;
    const semantic = await semanticItemHash(baseItem({ externalId: "jade", revision: 2 }));
    const recordAt = async (externalId: string, revision: number, semanticHash: string) =>
      insertRecord(world.database, {
        site_id: "costa-demo",
        source: "srv-content-platform",
        external_id: externalId,
        revision,
        semantic_hash: semanticHash,
        content_hash: "f".repeat(64),
        state_json: JSON.stringify({ externalId, revision, withdrawn: false, replacementSourceId: null, facts: baseFacts(), copy: {}, media: [], coverIndex: null, constructionUpdates: [] }),
        cms_json: null,
        observed_at: "2026-12-21T12:00:00Z",
        accepted_at: "2026-12-21T12:00:00Z",
        availability: "available",
        withdrawn: 0,
        withdrawn_at: null,
        replacement_source_id: null,
        payload_r2_key: null,
      });
    await recordAt("ahead", 4, "c".repeat(64));
    await recordAt("stale", 2, "d".repeat(64));
    nowMs += 2 * 60 * 60 * 1000;
    const report = await reconcileBatch(
      world.database,
      world.source,
      site,
      {
        items: [
          { externalId: "jade", revision: 2, semanticHash: semantic },
          { externalId: "ahead", revision: 1, semanticHash: "c".repeat(64) },
          { externalId: "stale", revision: 3, semanticHash: "d".repeat(64) },
          { externalId: "missing", revision: 4, semanticHash: "e".repeat(64) },
        ],
      },
      nowMs,
    );
    const r = report.report as Record<string, any>;
    expect(r.counts).toMatchObject({ digestItems: 4, platformItems: 4, matching: 1, missing: 1, stale: 1, ahead: 1, extra: 1 });
    expect(r.missing).toEqual([{ externalId: "missing", revision: 4 }]);
    expect(r.ahead).toEqual([{ externalId: "ahead", digestRevision: 1, platformRevision: 4 }]);
    expect(r.stale).toEqual([{ externalId: "stale", digestRevision: 3, platformRevision: 2 }]);
    expect(r.extra).toEqual([{ externalId: "extra", platformRevision: 1, availability: "available" }]);
    expect(fetchedUrls).toEqual([]);
    const count = await world.database.prepare("SELECT COUNT(*) AS n FROM ingest_batches").first<{ n: number }>();
    expect(count?.n).toBe(1);
    // A full listing digest hashes the same declared item as its semantic item.
    const full = await reconcileBatch(world.database, world.source, site, { items: [baseItem({ externalId: "jade", revision: 2 })] }, nowMs);
    expect((full.report as Record<string, any>).counts.matching).toBe(1);
  });
});

describe("ingestion media failures and retries", () => {
  it("rejects only the mismatching media, accepts the listing, and retries exhausted media as failed", async () => {
    const good = await addMedia("good-media", { category: "showroom", order: 0 });
    const bytes = bytesOf("wrong-bytes");
    const wrongSha = await sha256Hex(bytes);
    // Server serves "good-media" bytes under the wrong sha URL; declared sha will not match.
    const mismatch = mediaEntry(wrongSha, { order: 1, category: "interior", url: `https://static.casamigo.net/${wrongSha.slice(0, 8)}.webp` });
    mediaBytes.set(wrongSha, bytesOf("good-media")); // wrong served bytes
    const posted = await submit("replace", [baseItem({ media: [good, mismatch], coverIndex: 0 })]);
    const jobs = await runBatch(String(posted.body.batchId));
    const mediaJob = jobs[0] as Extract<IngestJob, { kind: "ingest-media" }>;
    await runMedia(mediaJob);
    const item = (await readBatchItems(world.database, String(posted.body.batchId)))[0]!;
    expect(item.outcome).toBe("accepted");
    const mediaResults = JSON.parse(item.media_json!).results as Record<string, unknown>[];
    expect(mediaResults).toContainEqual(expect.objectContaining({ sha256: good.sha256, outcome: "uploaded" }));
    expect(mediaResults).toContainEqual(expect.objectContaining({ sha256: wrongSha, outcome: "rejected", reason: "media_hash_mismatch" }));
    expect(world.siteMcp.listing("jade", "en")!.data.cover).toBeTruthy();

    // Transient failures: first attempt fails with 503; retry job is enqueued with delay; 24h exhaustion marks media_failed.
    const transient = await addMedia("transient", { category: "exterior" });
    const failFetch = (async () => new Response("unavailable", { status: 503, headers: { "retry-after": "60" } })) as typeof fetch;
    const posted2 = await submit("replace", [baseItem({ externalId: "wave", media: [transient], coverIndex: 0 })], { advanceMs: 2 * 60 * 60 * 1000 });
    const jobs2 = await runBatch(String(posted2.body.batchId));
    const follow1 = await runMedia(jobs2[0] as Extract<IngestJob, { kind: "ingest-media" }>, { fetchImpl: failFetch });
    expect(follow1).toHaveLength(1);
    expect(follow1[0]).toMatchObject({ kind: "ingest-media", externalId: "wave" });
    let row = await readMediaRow(world.database, "costa-demo", "srv-content-platform", transient.sha256);
    expect(row).toMatchObject({ status: "pending", attempts: 1 });
    expect(row!.next_attempt_at).toBeTruthy();
    const follow2 = await runMedia(jobs2[0] as Extract<IngestJob, { kind: "ingest-media" }>, { fetchImpl: failFetch, advanceMs: 25 * 60 * 60 * 1000 });
    expect(follow2).toEqual([]);
    row = await readMediaRow(world.database, "costa-demo", "srv-content-platform", transient.sha256);
    expect(row?.status).toBe("failed");
    const failedItem = (await readBatchItems(world.database, String(posted2.body.batchId)))[0]!;
    expect(failedItem.outcome).toBe("media_failed");
    const failedBatch = (await readBatch(world.database, String(posted2.body.batchId)))!;
    expect(failedBatch.status).toBe("partial");
    expect(JSON.parse(failedBatch.counts_json)).toMatchObject({ media_failed: 1 });
  });
});

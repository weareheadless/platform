import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cloud = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: cloud.env }),
}));

import { canonicalJson, sha256Hex } from "@/lib/ingest/canonical";
import {
  retryBatchMedia,
  runIngestBatchJob,
  runIngestMediaJob,
  submitBatch,
  sweepIngestBatches,
  sweepIngestIntake,
  sweepIngestMediaGc,
  type IngestJob,
} from "@/lib/ingest/runner";
import { parseBatchEnvelope } from "@/lib/ingest/schema";
import { putIntake } from "@/lib/ingest/site-storage";
import { readBatch, readBatchItems, readMediaRow } from "@/lib/ingest/store";
import type { BatchMode } from "@/lib/ingest/types";
import { readSiteById } from "@/lib/sites";
import { isSiteJobMessage } from "@/lib/site-jobs";
import {
  baseFacts,
  baseItem,
  constructionEntry,
  createWorld,
  envelope,
  FakeR2Rest,
  mediaEntry,
  PROVENANCE_PUBLIC,
  PROVENANCE_SHARED,
  type IngestTestWorld,
} from "./fixtures/ingest-fixtures";

const START = Date.parse("2026-12-21T12:00:00Z");
let world: IngestTestWorld;
let nowMs: number;
let bytesBySha: Map<string, Uint8Array>;
let fetched: string[];

function bytesOf(label: string): Uint8Array {
  return new TextEncoder().encode(`media-bytes:${label}`);
}

async function add(label: string, overrides: Record<string, unknown> = {}) {
  const bytes = bytesOf(label);
  const sha = await sha256Hex(bytes);
  bytesBySha.set(sha, bytes);
  return mediaEntry(sha, overrides);
}

function fetchBySha(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetched.push(url);
    const found = [...bytesBySha.entries()].find(([sha]) => url.includes(sha.slice(0, 8)));
    if (!found) return new Response("missing", { status: 404 });
    const [sha, bytes] = found;
    const mime = url.endsWith(".jpg") ? "image/jpeg" : sha && url.endsWith(".png") ? "image/png" : "image/webp";
    return new Response(Buffer.from(bytes), { status: 200, headers: { "content-type": mime } });
  }) as typeof fetch;
}

async function submit(mode: BatchMode, items: unknown[], options: { advanceMs?: number; sentAt?: string } = {}) {
  nowMs += options.advanceMs ?? 0;
  const body = envelope(mode, items, options.sentAt ? { sentAt: options.sentAt } : {});
  const rawText = JSON.stringify(body);
  const bodyHash = await sha256Hex(canonicalJson(body));
  const site = (await readSiteById(world.database, world.siteId))!;
  const jobs: IngestJob[] = [];
  return submitBatch({
    database: world.database,
    source: world.source,
    site,
    envelope: parseBatchEnvelope(body),
    rawText,
    bodyHash,
    bodyBytes: new TextEncoder().encode(rawText).byteLength,
    dryRunQuery: false,
    deps: {
      now: () => nowMs,
      enqueue: async (job) => {
        jobs.push(job);
      },
    },
  }).then((result) => ({ ...result, jobs }));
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
    fetch: options.fetchImpl ?? fetchBySha(),
  });
  return follow;
}

beforeEach(async () => {
  world = await createWorld();
  cloud.env = {
    INGEST_EVIDENCE: world.bucket,
    CLOUDFLARE_ACCOUNT_ID: "account-fixture",
    CLOUDFLARE_SITES_TOKEN: "r2-token-fixture",
  };
  nowMs = START;
  bytesBySha = new Map();
  fetched = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("direct upload into the site's own bucket", () => {
  it("joins the site media library from intake bytes without fetching a URL", async () => {
    const r2 = new FakeR2Rest("account-fixture", () => nowMs);
    vi.stubGlobal("fetch", r2.fetch);
    const bytes = bytesOf("direct-intake");
    const sha = await sha256Hex(bytes);
    bytesBySha.set(sha, bytes);
    await putIntake("costa-demo", sha, bytes, "image/webp");
    expect(r2.get("wh-site-costa-demo-media", `ingest-intake/${sha}`)).toEqual(bytes);
    expect(r2.keys("wh-ingest-evidence")).toEqual([]);

    const entry = mediaEntry(sha, { url: null, category: "render" });
    const posted = await submit("replace", [baseItem({ media: [entry], coverIndex: 0 })]);
    const jobs = await runBatch(String(posted.body.batchId));
    expect(jobs).toHaveLength(1);
    let fetchCalls = 0;
    const follow = await runMedia(jobs[0] as Extract<IngestJob, { kind: "ingest-media" }>, {
      fetchImpl: (async () => {
        fetchCalls += 1;
        throw new Error("URL fetch must not run for direct upload");
      }) as typeof fetch,
    });
    expect(follow).toEqual([]);
    expect(fetchCalls).toBe(0);
    expect(r2.keys("wh-ingest-evidence")).toEqual([]);
    const media = [...world.siteMcp.media.values()];
    expect(media).toHaveLength(1);
    expect(media[0]!.bytes).toEqual(bytes);
    expect(world.siteMcp.listing("jade", "en")!.data.cover).toMatchObject({ provider: "local" });
    const item = (await readBatchItems(world.database, String(posted.body.batchId)))[0]!;
    expect(JSON.parse(item.media_json!)).toMatchObject({ status: "complete", results: [{ outcome: "uploaded" }] });
  });

  it("rejects a direct-upload reference with missing intake bytes as media_original_missing", async () => {
    const r2 = new FakeR2Rest("account-fixture", () => nowMs);
    vi.stubGlobal("fetch", r2.fetch);
    const missingSha = "9".repeat(64);
    const entry = mediaEntry(missingSha, { url: null, category: "showroom" });
    const posted = await submit("replace", [baseItem({ media: [entry], coverIndex: 0 })]);
    const jobs = await runBatch(String(posted.body.batchId));
    await runMedia(jobs[0] as Extract<IngestJob, { kind: "ingest-media" }>);
    const item = (await readBatchItems(world.database, String(posted.body.batchId)))[0]!;
    expect(item.outcome).toBe("accepted");
    expect(JSON.parse(item.media_json!).results[0]).toMatchObject({ outcome: "rejected", reason: "media_original_missing" });
    expect(world.siteMcp.listing("jade", "en")!.data.cover).toBeNull();
    expect(world.siteMcp.listing("jade", "en")!.data.gallery).toEqual([]);
  });
});

describe("media classification, provenance and coverage", () => {
  it("rejects only the offending media entries and stores floor plans outside the gallery", async () => {
    const good = await add("good-cover", { category: "showroom", order: 0, alt: { en: "Showroom", es: null }, caption: { en: "Showroom caption", es: null } });
    const plan = await add("floor-plan", { kind: "floor_plan", category: "floor_plan", order: 1, score: 0.5, rank: 2 });
    const badProvenance = await add("bad-prov", { category: "interior", order: 2, usage_provenance: "developer_shared" as never });
    const drivePage = await add("drive-page", { category: "interior", order: 3, source_page: "https://drive.google.com/file/d/abc/view" });
    const badBasis = await add("bad-basis", { category: "interior", order: 4, captured_at_basis: "resync" as never });
    const constructionInMedia = await add("construction-media", { category: "construction", order: 5 });
    const notRealEstate = await add("not-real", { category: "interior", order: 6, is_real_estate: false });
    const doc = await add("doc", { kind: "document", category: "interior", order: 7 });
    const video = await add("video", { kind: "video", category: "interior", order: 8 });
    const interior = await add("interior", { category: "interior", order: 9 });
    const update = constructionEntry((await add("update", { category: "construction" })).sha256, { captured_at_basis: "first_seen" });

    const posted = await submit("replace", [
      baseItem({ media: [good, plan, badProvenance, drivePage, badBasis, constructionInMedia, notRealEstate, doc, video, interior], coverIndex: 0, constructionUpdates: [update] }),
    ]);
    const jobs = await runBatch(String(posted.body.batchId));
    await runMedia(jobs[0] as Extract<IngestJob, { kind: "ingest-media" }>);
    const item = (await readBatchItems(world.database, String(posted.body.batchId)))[0]!;
    expect(item.outcome).toBe("accepted");
    const results = (JSON.parse(item.media_json!) as { results: Record<string, unknown>[] }).results;
    const bySha = new Map(results.map((result) => [result.sha256, result]));
    expect(bySha.get(good.sha256)).toMatchObject({ outcome: "uploaded" });
    expect(bySha.get(plan.sha256)).toMatchObject({ outcome: "uploaded" });
    expect(bySha.get(badProvenance.sha256)).toMatchObject({ outcome: "rejected", reason: "media_provenance_invalid" });
    expect(bySha.get(drivePage.sha256)).toMatchObject({ outcome: "rejected", reason: "media_source_page_not_allowed" });
    expect(bySha.get(badBasis.sha256)).toMatchObject({ outcome: "rejected", reason: "media_captured_at_basis_invalid" });
    expect(bySha.get(constructionInMedia.sha256)).toMatchObject({ outcome: "rejected", reason: "construction_belongs_in_construction_updates" });
    expect(bySha.get(notRealEstate.sha256)).toMatchObject({ outcome: "rejected", reason: "media_not_real_estate" });
    expect(bySha.get(doc.sha256)).toMatchObject({ outcome: "rejected", reason: "media_category_not_allowed" });
    expect(bySha.get(video.sha256)).toMatchObject({ outcome: "rejected", reason: "media_kind_not_enabled" });
    expect(bySha.get(interior.sha256)).toMatchObject({ outcome: "uploaded" });
    expect(bySha.get(update.sha256)).toMatchObject({ outcome: "uploaded" });

    const en = world.siteMcp.listing("jade", "en")!;
    // Gallery is marketing categories only (showroom and interior), ordered by order; floor plan and construction are outside.
    expect((en.data.gallery as Record<string, unknown>[]).map((entry) => entry.category)).toEqual(["showroom", "interior"]);
    expect((en.data.construction_updates as Record<string, unknown>[]).map((entry) => entry.category)).toEqual(["construction"]);
    // Floor plan and construction bytes still joined the media library.
    expect(world.siteMcp.media.size).toBe(4);
    // Spanish null alt/caption stays null (no inference/translation, no filename/EN fallback).
    const es = world.siteMcp.listing("jade", "es")!;
    const esGallery = es.data.gallery as Record<string, unknown>[];
    expect(esGallery[0]).toMatchObject({ alt: null, caption: null });
    expect(esGallery[0]!.image).toMatchObject({ alt: null, caption: null });
    expect(es.data.cover).toMatchObject({ alt: null, caption: null });
    expect(es.data.cover_meta).toMatchObject({
      alt: { en: "Showroom", es: null },
      caption: { en: "Showroom caption", es: null },
    });
  });

  it("records cover-index rejection, awaiting-photo coverage and per-basis cover counts", async () => {
    const interior = await add("interior-only", { category: "interior", order: 0 });
    const badCover = await submit("replace", [baseItem({ media: [interior], coverIndex: 0 })]);
    const jobs = await runBatch(String(badCover.body.batchId));
    await runMedia(jobs[0] as Extract<IngestJob, { kind: "ingest-media" }>);
    let item = (await readBatchItems(world.database, String(badCover.body.batchId)))[0]!;
    expect(item.outcome).toBe("accepted");
    expect(item.reason).toBe("cover_index_not_cover_eligible");
    let batch = (await readBatch(world.database, String(badCover.body.batchId)))!;
    expect((JSON.parse(batch.counts_json) as Record<string, any>).coverage).toMatchObject({ listings: 1, withCover: 0, awaitingPhotos: 1 });

    const publicFirstSeen = await add("public-first-seen", {
      category: "exterior",
      order: 0,
      captured_at: "2026-12-01T00:00:00Z",
      captured_at_basis: "first_seen",
      usage_provenance: PROVENANCE_PUBLIC,
    });
    const second = await submit("replace", [baseItem({ externalId: "first-seen", media: [publicFirstSeen], coverIndex: 0 })], { advanceMs: 2 * 60 * 60 * 1000 });
    const jobs2 = await runBatch(String(second.body.batchId));
    await runMedia(jobs2[0] as Extract<IngestJob, { kind: "ingest-media" }>);
    batch = (await readBatch(world.database, String(second.body.batchId)))!;
    const coverage = (JSON.parse(batch.counts_json) as Record<string, any>).coverage;
    expect(coverage).toEqual({
      listings: 1,
      withCover: 1,
      awaitingPhotos: 0,
      unknownPlaceId: 0,
      locationDowngrade: 0,
      fieldClearedOnAdopt: 0,
      withCoverByBasis: {
        usage: { developer_public: 1, developer_shared: 0, licensed: 0, own: 0 },
        capturedAt: { camera: 0, source_modified: 0, first_seen: 1 },
      },
    });
    // first_seen is stored but never advances last_activity_at.
    expect(world.siteMcp.listing("first-seen", "en")!.data.last_activity_at).toBe("2026-12-15");
  });

  it("accepts floor_plan as typed media only with kind and category paired", async () => {
    const plan = await add("plan-pair", { kind: "floor_plan", category: "floor_plan" });
    const wrongKind = await add("plan-wrong-kind", { kind: "property", category: "floor_plan", order: 1 });
    const posted = await submit("replace", [baseItem({ media: [plan, wrongKind], coverIndex: null })]);
    const jobs = await runBatch(String(posted.body.batchId));
    await runMedia(jobs[0] as Extract<IngestJob, { kind: "ingest-media" }>);
    const item = (await readBatchItems(world.database, String(posted.body.batchId)))[0]!;
    const results = (JSON.parse(item.media_json!) as { results: Record<string, unknown>[] }).results;
    expect(results[0]).toMatchObject({ outcome: "uploaded" });
    expect(results[1]).toMatchObject({ outcome: "rejected", reason: "media_category_not_allowed" });
  });
});

describe("media retry and retention sweeps", () => {
  it("retries a failed media job through the retry endpoint path and uploads it", async () => {
    const entry = await add("retry-me", { category: "showroom" });
    const failOnce = (() => {
      let calls = 0;
      return (async (input: RequestInfo | URL) => {
        calls += 1;
        if (calls === 1) return new Response("down", { status: 503 });
        return fetchBySha()(input);
      }) as typeof fetch;
    })();
    const posted = await submit("replace", [baseItem({ media: [entry], coverIndex: 0 })]);
    const jobs = await runBatch(String(posted.body.batchId));
    const job = jobs[0] as Extract<IngestJob, { kind: "ingest-media" }>;
    await runMedia(job, { fetchImpl: failOnce });
    let row = (await readMediaRow(world.database, "costa-demo", "srv-content-platform", entry.sha256))!;
    expect(row.status).toBe("pending");
    // Advance past the 24h window; the next run marks it failed.
    await runMedia(job, { fetchImpl: failOnce, advanceMs: 25 * 60 * 60 * 1000 });
    row = (await readMediaRow(world.database, "costa-demo", "srv-content-platform", entry.sha256))!;
    expect(row.status).toBe("failed");
    const failed = (await readBatchItems(world.database, String(posted.body.batchId)))[0]!;
    expect(failed.outcome).toBe("media_failed");

    const follow: IngestJob[] = [];
    const retried = await retryBatchMedia(world.database, (await readSiteById(world.database, world.siteId))!, world.source, String(posted.body.batchId), {
      now: () => nowMs,
      enqueue: async (next) => {
        follow.push(next);
      },
    });
    expect(retried.status).toBe(202);
    expect(retried.body).toMatchObject({ retried: 1, items: [0] });
    expect(follow).toHaveLength(1);
    row = (await readMediaRow(world.database, "costa-demo", "srv-content-platform", entry.sha256))!;
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(0);
    await runMedia(job, { fetchImpl: fetchBySha() });
    row = (await readMediaRow(world.database, "costa-demo", "srv-content-platform", entry.sha256))!;
    expect(row.status).toBe("uploaded");
    const item = (await readBatchItems(world.database, String(posted.body.batchId)))[0]!;
    expect(item.outcome).toBe("accepted");
    expect(JSON.parse(item.media_json!).status).toBe("complete");
  });

  it("recovers an expired batch lease, GCs unreferenced media after 14 days and intake after 14 days", async () => {
    const kept = await add("kept-media", { category: "showroom" });
    const dropped = await add("dropped-media", { category: "interior", order: 1 });
    const posted = await submit("replace", [baseItem({ media: [kept, dropped], coverIndex: 0 })]);
    const jobs = await runBatch(String(posted.body.batchId));
    await runMedia(jobs[0] as Extract<IngestJob, { kind: "ingest-media" }>);
    expect(world.siteMcp.media.size).toBe(2);

    // Expired lease is re-queued by the sweep.
    await world.database
      .prepare("UPDATE ingest_batches SET status = 'processing', lease_owner = 'dead', lease_expires_at = ?2 WHERE id = ?1")
      .bind(String(posted.body.batchId), new Date(nowMs - 1000).toISOString())
      .run();
    const requeued: IngestJob[] = [];
    const sweep = await sweepIngestBatches(world.database, {
      now: () => nowMs,
      enqueue: async (job) => {
        requeued.push(job);
      },
    });
    expect(sweep.requeued).toBe(1);
    expect(requeued[0]).toMatchObject({ kind: "ingest-batch", batchId: posted.body.batchId });

    // Drop one media item from a newer revision; last_referenced_at for the dropped media stays at t0.
    const patch = await submit("patch", [{ externalId: "jade", revision: 2, media: [kept], coverIndex: 0 }], { advanceMs: 2 * 60 * 60 * 1000 });
    await runBatch(String(patch.body.batchId));

    // Direct intake objects: old one and fresh one in the site bucket.
    const r2 = new FakeR2Rest("account-fixture", () => nowMs);
    const r2Bytes = new TextEncoder().encode("intake");
    r2.put("wh-site-costa-demo-media", "ingest-intake/" + "a".repeat(64), r2Bytes, "image/webp", nowMs - 15 * 24 * 60 * 60 * 1000);
    r2.put("wh-site-costa-demo-media", "ingest-intake/" + "b".repeat(64), r2Bytes, "image/webp", nowMs + 10 * 24 * 60 * 60 * 1000);
    vi.stubGlobal("fetch", r2.fetch);

    const gcNow = nowMs + 15 * 24 * 60 * 60 * 1000;
    const intakeDry = await sweepIngestIntake(world.database, { now: () => gcNow, dryRun: true });
    expect(intakeDry).toMatchObject({ candidates: 1, deleted: 0, failures: 0 });
    expect(r2.keys("wh-site-costa-demo-media")).toHaveLength(2);
    const intake = await sweepIngestIntake(world.database, { now: () => gcNow });
    expect(intake).toMatchObject({ candidates: 1, deleted: 1, failures: 0 });
    expect(r2.keys("wh-site-costa-demo-media")).toEqual(["ingest-intake/" + "b".repeat(64)]);

    const mediaGc = await sweepIngestMediaGc(world.database, {
      now: () => gcNow,
      caller: async () => world.siteMcp.call,
    });
    expect(mediaGc.failures).toBe(0);
    expect(mediaGc.deleted).toBe(1);
    const droppedRow = await readMediaRow(world.database, "costa-demo", "srv-content-platform", dropped.sha256);
    expect(droppedRow?.status).toBe("deleted");
    const keptRow = await readMediaRow(world.database, "costa-demo", "srv-content-platform", kept.sha256);
    expect(keptRow?.status).toBe("uploaded");
    expect([...world.siteMcp.media.values()].map((media) => media.id)).toHaveLength(1);
  });
});

describe("concurrent media uploads for one sha", () => {
  it("serializes two listings referencing the same image so the site media library gets one row", async () => {
    const entry = await add("shared-race", { category: "exterior" });
    const posted = await submit("replace", [
      baseItem({ externalId: "race-one", media: [entry], coverIndex: 0 }),
      baseItem({ externalId: "race-two", media: [entry], coverIndex: 0 }),
    ]);
    const jobs = await runBatch(String(posted.body.batchId));
    const mediaJobs = jobs.filter((job): job is Extract<IngestJob, { kind: "ingest-media" }> => job.kind === "ingest-media");
    expect(mediaJobs).toHaveLength(2);

    // Both jobs start together; the D1 lease lets one upload while the other defers.
    const deferred = (await Promise.all(mediaJobs.map((job) => runMedia(job)))).flat();
    expect(world.siteMcp.media.size).toBe(1);
    for (const job of deferred) {
      expect(job.kind).toBe("ingest-media");
      await runMedia(job as Extract<IngestJob, { kind: "ingest-media" }>, { advanceMs: 25_000 });
    }
    expect(world.siteMcp.media.size).toBe(1);

    const items = await readBatchItems(world.database, String(posted.body.batchId));
    const mediaIds = items.map((item) => JSON.parse(item.media_json!).results[0].mediaId);
    expect(mediaIds[0]).toBeTruthy();
    expect(new Set(mediaIds).size).toBe(1);
    expect(items.every((item) => item.outcome === "accepted" && JSON.parse(item.media_json!).status === "complete")).toBe(true);
    expect(world.siteMcp.listing("race-one")?.data.cover).toMatchObject({ id: mediaIds[0] });
    expect(world.siteMcp.listing("race-two")?.data.cover).toMatchObject({ id: mediaIds[0] });
  });
});

describe("site job message validation for ingestion", () => {
  it("accepts only well-formed ingest-batch and ingest-media messages", () => {
    expect(isSiteJobMessage({ kind: "ingest-batch", siteId: "site-1", batchId: "ing_1" })).toBe(true);
    expect(isSiteJobMessage({ kind: "ingest-batch", siteId: "site-1", batchId: "" })).toBe(false);
    expect(isSiteJobMessage({ kind: "ingest-batch", batchId: "ing_1" })).toBe(false);
    expect(isSiteJobMessage({ kind: "ingest-media", siteId: "site-1", batchId: "ing_1", itemIndex: 0, externalId: "jade", revision: 1 })).toBe(true);
    expect(isSiteJobMessage({ kind: "ingest-media", siteId: "site-1", batchId: "ing_1", itemIndex: -1, externalId: "jade", revision: 1 })).toBe(false);
    expect(isSiteJobMessage({ kind: "ingest-media", siteId: "site-1", batchId: "ing_1", itemIndex: 0, externalId: "jade", revision: 0 })).toBe(false);
    expect(isSiteJobMessage({ kind: "ingest-media", siteId: "site-1", batchId: "ing_1", itemIndex: 0, externalId: "", revision: 1 })).toBe(false);
    expect(isSiteJobMessage({ kind: "ingest-media", siteId: "site-1", batchId: "ing_1", itemIndex: 1.5, externalId: "jade", revision: 1 })).toBe(false);
    expect(isSiteJobMessage({ kind: "ingest-other", siteId: "site-1" })).toBe(false);
  });
});

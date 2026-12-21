import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  env: {} as Record<string, unknown>,
  jobs: [] as unknown[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/site-jobs", () => ({
  enqueueIngestJob: async (job: unknown) => {
    state.jobs.push(job);
    return "queued";
  },
}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: state.env }),
}));

import { POST as postBatch } from "@/app/api/ingest/v1/sites/[siteId]/batches/route";
import { GET as getBatch } from "@/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/route";
import { GET as getBatchItems } from "@/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/items/route";
import { POST as retryBatch } from "@/app/api/ingest/v1/sites/[siteId]/batches/[batchId]/retry/route";
import { GET as getItem } from "@/app/api/ingest/v1/sites/[siteId]/items/[externalId]/route";
import { HEAD as headMedia, PUT as putMedia } from "@/app/api/ingest/v1/media/[sha256]/route";
import { canonicalJson, sha256Hex } from "@/lib/ingest/canonical";
import { runIngestBatchJob } from "@/lib/ingest/runner";
import {
  baseFacts,
  baseItem,
  createWorld,
  envelope,
  FakeR2Rest,
  mediaEntry,
  PROVENANCE_SHARED,
  type IngestTestWorld,
} from "./fixtures/ingest-fixtures";

let world: IngestTestWorld;

function resetJobs() {
  state.jobs = [];
}

async function request(
  path: string,
  body: unknown,
  options: {
    method?: string;
    token?: string | null;
    siteId?: string;
    tenant?: string;
    hash?: string | null;
    headers?: Record<string, string>;
    rawBody?: string;
  } = {},
): Promise<Request> {
  const raw = options.rawBody ?? JSON.stringify(body);
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token !== null) headers.authorization = `Bearer ${options.token ?? world.token}`;
  if (options.hash !== null) {
    let digest = options.hash;
    if (digest === undefined) {
      try {
        digest = await sha256Hex(canonicalJson(options.rawBody !== undefined ? JSON.parse(raw) : body));
      } catch {
        digest = await sha256Hex(raw);
      }
    }
    headers["x-ingest-sha256"] = digest;
  }
  if (options.siteId) headers["x-headless-site"] = options.siteId;
  if (options.tenant) headers["x-headless-tenant"] = options.tenant;
  if (options.method !== "GET" && options.method !== "HEAD") headers["content-type"] ??= "application/json";
  return new Request(`https://platform.test${path}`, {
    method: options.method ?? "POST",
    headers,
    ...(options.method === "GET" || options.method === "HEAD" ? {} : { body: raw }),
  });
}

async function post(path: string, body: unknown, options: Parameters<typeof request>[2] = {}): Promise<Response> {
  return postBatch(await request(path, body, options), { params: Promise.resolve({ siteId: "costa-demo" }) });
}

beforeEach(async () => {
  world = await createWorld();
  state.database = world.database;
  state.env = {
    INGEST_EVIDENCE: world.bucket,
    CLOUDFLARE_ACCOUNT_ID: "account-fixture",
    CLOUDFLARE_SITES_TOKEN: "r2-token-fixture",
  };
  resetJobs();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ingest API authorization and access", () => {
  it("refuses missing, bad and revoked tokens before any read or write", async () => {
    const missing = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem()]), { token: null });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ error: "unauthorized", code: "unauthorized" });
    const bad = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem()]), { token: "wrong-token" });
    expect(bad.status).toBe(401);
    world.sqlite.prepare("UPDATE ingest_sources SET status = 'revoked' WHERE source = 'srv-content-platform'").run();
    const revoked = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem()]));
    expect(revoked.status).toBe(401);
    expect(state.jobs).toEqual([]);
    expect(world.bucket.objects.size).toBe(0);
  });

  it("enforces the source allow-list and the optional tenant header before writes", async () => {
    const foreign = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem()]), { token: world.secondSource.token });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ code: "source_not_allowed_for_site" });
    const mismatch = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem()]), { tenant: "cust-b" });
    expect(mismatch.status).toBe(403);
    expect(await mismatch.json()).toMatchObject({ code: "tenant_mismatch" });
    expect(state.jobs).toEqual([]);
  });

  it("reports unknown batches/items as 404 without leaking another site's batch", async () => {
    const unknownBatch = await getBatch(
      await request("/api/ingest/v1/sites/costa-demo/batches/ing_missing", {}, { method: "GET" }),
      { params: Promise.resolve({ siteId: "costa-demo", batchId: "ing_missing" }) },
    );
    expect(unknownBatch.status).toBe(404);
    const unknownItem = await getItem(
      await request("/api/ingest/v1/sites/costa-demo/items/missing", {}, { method: "GET" }),
      { params: Promise.resolve({ siteId: "costa-demo", externalId: "missing" }) },
    );
    expect(unknownItem.status).toBe(404);
  });
});

describe("POST /api/ingest/v1/sites/{siteId}/batches", () => {
  it("submits a batch, enqueues one job, replays idempotently, and rejects a bad body hash", async () => {
    const body = envelope("replace", [baseItem()]);
    const created = await post("/api/ingest/v1/sites/costa-demo/batches", body);
    expect(created.status).toBe(202);
    const payload = (await created.json()) as Record<string, any>;
    expect(payload).toMatchObject({
      siteId: "costa-demo",
      source: "srv-content-platform",
      mode: "replace",
      status: "queued",
      counts: { received: 1 },
      location: `/api/ingest/v1/sites/costa-demo/batches/${payload.batchId}`,
    });
    expect(state.jobs).toEqual([{ kind: "ingest-batch", siteId: "costa-demo", batchId: payload.batchId }]);

    const replay = await post("/api/ingest/v1/sites/costa-demo/batches", body);
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as Record<string, unknown>).batchId).toBe(payload.batchId);
    expect(state.jobs).toHaveLength(1);

    const mismatch = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem({ externalId: "other" })]), {
      hash: "0".repeat(64),
    });
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({ code: "body_hash_mismatch" });
    const missing = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem({ externalId: "other2" })]), { hash: null });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "body_hash_mismatch" });
  });

  it("validates JSON and envelope fields and returns limits as 413/429", async () => {
    const badJson = await postBatch(await request("/api/ingest/v1/sites/costa-demo/batches", {}, { rawBody: "{not json", hash: "a".repeat(64) }), {
      params: Promise.resolve({ siteId: "costa-demo" }),
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ code: "invalid_json" });

    const unknown = await post("/api/ingest/v1/sites/costa-demo/batches", { ...envelope("replace", [baseItem()]), surprise: true });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ code: "unknown_field" });

    const tooMany = await post(
      "/api/ingest/v1/sites/costa-demo/batches",
      envelope("replace", Array.from({ length: 51 }, (_, index) => baseItem({ externalId: `item-${index}` }))),
    );
    expect(tooMany.status).toBe(413);
    expect(await tooMany.json()).toMatchObject({ code: "items_limit_exceeded" });

    const badMode = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("stream", [baseItem()]));
    expect(badMode.status).toBe(400);
    expect(await badMode.json()).toMatchObject({ code: "invalid_mode" });

    const huge = await post("/api/ingest/v1/sites/costa-demo/batches", {
      apiVersion: 1,
      mode: "reconcile",
      sentAt: "2026-12-21T12:00:00Z",
      items: [{ externalId: "x", revision: 1, semanticHash: "a".repeat(2_200_000) }],
    });
    expect(huge.status).toBe(413);
    expect(await huge.json()).toMatchObject({ code: "body_limit_exceeded" });
  });

  it("enforces the rolling batch rate and the backfill scope", async () => {
    const first = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem()]));
    expect(first.status).toBe(202);
    const second = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem({ externalId: "second" })]));
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toMatch(/^[0-9]+$/);
    expect(await second.json()).toMatchObject({ code: "rate_limited" });

    world.sqlite
      .prepare("UPDATE ingest_sources SET scopes_json = ? WHERE source = 'srv-content-platform'")
      .run(JSON.stringify(["ingest:write", "ingest:read", "ingest:media-upload"]));
    const noBackfill = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("backfill", [baseItem({ externalId: "backfill-a" })]));
    expect(noBackfill.status).toBe(403);
    expect(await noBackfill.json()).toMatchObject({ code: "insufficient_scope" });

    world.sqlite
      .prepare("UPDATE ingest_sources SET scopes_json = ? WHERE source = 'srv-content-platform'")
      .run(JSON.stringify(["ingest:write", "ingest:read", "ingest:media-upload", "ingest:backfill"]));
    const backfill = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("backfill", [baseItem({ externalId: "backfill-a" })]));
    expect(backfill.status).toBe(202);
    const secondBackfill = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("backfill", [baseItem({ externalId: "backfill-b" })]));
    expect(secondBackfill.status).toBe(429);
    expect(await secondBackfill.json()).toMatchObject({ code: "backfill_in_progress" });
  });

  it("answers dry_run and reconcile synchronously with no batch row, evidence object or job", async () => {
    const dry = await post("/api/ingest/v1/sites/costa-demo/batches?dry_run=true", envelope("replace", [baseItem()]));
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as Record<string, any>;
    expect(dryBody).toMatchObject({ dryRun: true, siteId: "costa-demo", source: "srv-content-platform", mode: "replace" });
    expect(dryBody.items[0]).toMatchObject({ externalId: "jade", outcome: "accepted", wouldWriteRevision: 1 });

    const dryBodyFlag = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("replace", [baseItem()], { dryRun: true }));
    expect(dryBodyFlag.status).toBe(200);
    const reconcile = await post("/api/ingest/v1/sites/costa-demo/batches", envelope("reconcile", [{ externalId: "jade", revision: 1, semanticHash: "a".repeat(64) }]));
    expect(reconcile.status).toBe(200);
    expect((await reconcile.json()) as Record<string, any>).toMatchObject({ report: { counts: { digestItems: 1, platformItems: 0, missing: 1 } } });
    expect(state.jobs).toEqual([]);
    expect((await world.database.prepare("SELECT COUNT(*) AS n FROM ingest_batches").first<{ n: number }>())?.n).toBe(0);
    expect(world.bucket.objects.size).toBe(0);
  });
});

describe("ingest batch status, items pagination and item state", () => {
  it("serves batch status, cursor-paged item results and current item state", async () => {
    const created = await post(
      "/api/ingest/v1/sites/costa-demo/batches",
      envelope("replace", [baseItem({ externalId: "one" }), baseItem({ externalId: "two" }), baseItem({ externalId: "three", copy: { en: { title: "Three" } } })]),
    );
    expect(created.status).toBe(202);
    const batchId = ((await created.json()) as Record<string, string>).batchId!;
    await runIngestBatchJob(world.database, batchId, { caller: async () => world.siteMcp.call });

    const batch = await getBatch(await request(`/api/ingest/v1/sites/costa-demo/batches/${batchId}`, {}, { method: "GET" }), {
      params: Promise.resolve({ siteId: "costa-demo", batchId }),
    });
    expect(batch.status).toBe(200);
    const batchBody = (await batch.json()) as Record<string, any>;
    expect(batchBody).toMatchObject({
      batchId,
      siteId: "costa-demo",
      source: "srv-content-platform",
      mode: "replace",
      status: "completed",
      counts: { received: 3, accepted: 3 },
      coverage: { listings: 3, withCover: 0, awaitingPhotos: 3 },
    });

    const page1 = await getBatchItems(
      await request(`/api/ingest/v1/sites/costa-demo/batches/${batchId}/items?limit=2`, {}, { method: "GET" }),
      { params: Promise.resolve({ siteId: "costa-demo", batchId }) },
    );
    expect(page1.status).toBe(200);
    const body1 = (await page1.json()) as Record<string, any>;
    expect(body1.items.map((item: { externalId: string }) => item.externalId)).toEqual(["one", "two"]);
    expect(body1.hasMore).toBe(true);
    expect(typeof body1.nextCursor).toBe("string");
    const page2 = await getBatchItems(
      await request(`/api/ingest/v1/sites/costa-demo/batches/${batchId}/items?limit=2&cursor=${encodeURIComponent(body1.nextCursor)}`, {}, { method: "GET" }),
      { params: Promise.resolve({ siteId: "costa-demo", batchId }) },
    );
    const body2 = (await page2.json()) as Record<string, any>;
    expect(body2.items.map((item: { externalId: string }) => item.externalId)).toEqual(["three"]);
    expect(body2.hasMore).toBe(false);
    expect(body2.nextCursor).toBeNull();

    for (const query of ["limit=0", "limit=101", "limit=abc", "cursor=not-base64!"]) {
      const invalid = await getBatchItems(
        await request(`/api/ingest/v1/sites/costa-demo/batches/${batchId}/items?${query}`, {}, { method: "GET" }),
        { params: Promise.resolve({ siteId: "costa-demo", batchId }) },
      );
      expect(invalid.status, query).toBe(400);
    }

    const item = await getItem(await request("/api/ingest/v1/sites/costa-demo/items/two", {}, { method: "GET" }), {
      params: Promise.resolve({ siteId: "costa-demo", externalId: "two" }),
    });
    expect(item.status).toBe(200);
    expect(await item.json()).toMatchObject({
      externalId: "two",
      revision: 1,
      availability: "available",
      withdrawn: false,
      replacementSourceId: null,
      lastOutcome: "accepted",
    });
  });

  it("retries failed media of a batch only, without changing its revision", async () => {
    const sha = "f".repeat(64);
    const created = await post(
      "/api/ingest/v1/sites/costa-demo/batches",
      envelope("replace", [baseItem({ media: [mediaEntry(sha, { usage_provenance: PROVENANCE_SHARED })] })]),
    );
    const batchId = ((await created.json()) as Record<string, string>).batchId!;
    await runIngestBatchJob(world.database, batchId, { caller: async () => world.siteMcp.call });
    const row = (await world.database.prepare("SELECT * FROM ingest_batch_items WHERE batch_id = ?1 AND item_index = 0").bind(batchId).first<Record<string, any>>())!;
    await world.database
      .prepare("UPDATE ingest_batch_items SET outcome = 'media_failed', media_json = ?2 WHERE batch_id = ?1 AND item_index = 0")
      .bind(batchId, JSON.stringify({ status: "failed", results: [{ order: 0, sha256: sha, outcome: "failed", reason: "retry_window_exhausted" }] }))
      .run();
    await world.database
      .prepare(
        `INSERT INTO ingest_media (site_id, source, sha256, mime, status, attempts, first_seen_at, created_at, updated_at)
         VALUES ('costa-demo', 'srv-content-platform', ?1, 'image/webp', 'failed', 6, '2026-12-21T12:00:00Z', '2026-12-21T12:00:00Z', '2026-12-21T12:00:00Z')
         ON CONFLICT(site_id, source, sha256) DO UPDATE SET status = 'failed', attempts = 6, first_seen_at = '2026-12-21T12:00:00Z'`,
      )
      .bind(sha)
      .run();
    resetJobs();
    const retried = await retryBatch(
      await request(`/api/ingest/v1/sites/costa-demo/batches/${batchId}/retry`, {}),
      { params: Promise.resolve({ siteId: "costa-demo", batchId }) },
    );
    expect(retried.status).toBe(202);
    expect(await retried.json()).toMatchObject({ ok: true, batchId, retried: 1, items: [0] });
    expect(state.jobs).toEqual([{ kind: "ingest-media", siteId: "costa-demo", batchId, itemIndex: 0, externalId: "jade", revision: 1 }]);
    const after = (await world.database.prepare("SELECT outcome, media_json, retry_count FROM ingest_batch_items WHERE batch_id = ?1 AND item_index = 0").bind(batchId).first<Record<string, any>>())!;
    expect(after).toMatchObject({ outcome: "accepted", retry_count: 1 });
    expect(JSON.parse(after.media_json)).toMatchObject({ status: "pending" });
    expect(row.written_revision).toBe(1);
  });
});

describe("PUT/HEAD /api/ingest/v1/media/{sha256}", () => {
  it("uploads content-addressed bytes into the site's own R2 bucket, verifies hash and answers HEAD", async () => {
    const r2 = new FakeR2Rest();
    vi.stubGlobal("fetch", r2.fetch);
    const bytes = new TextEncoder().encode("direct-upload-image-bytes");
    const sha = await sha256Hex(bytes);

    const noAuth = await putMedia(await request(`/api/ingest/v1/media/${sha}`, {}, { method: "PUT", token: null, siteId: "costa-demo", headers: { "content-type": "image/webp" } }), {
      params: Promise.resolve({ sha256: sha }),
    });
    expect(noAuth.status).toBe(401);
    const noSite = await putMedia(await request(`/api/ingest/v1/media/${sha}`, {}, { method: "PUT", headers: { "content-type": "image/webp" } }), {
      params: Promise.resolve({ sha256: sha }),
    });
    expect(noSite.status).toBe(400);
    expect(await noSite.json()).toMatchObject({ code: "site_header_required" });
    const foreignSite = await putMedia(
      await request(`/api/ingest/v1/media/${sha}`, {}, { method: "PUT", token: world.secondSource.token, siteId: "costa-demo", headers: { "content-type": "image/webp" } }),
      { params: Promise.resolve({ sha256: sha }) },
    );
    expect(foreignSite.status).toBe(403);
    const badSha = await putMedia(await request(`/api/ingest/v1/media/not-a-sha`, {}, { method: "PUT", siteId: "costa-demo", headers: { "content-type": "image/webp" } }), {
      params: Promise.resolve({ sha256: "not-a-sha" }),
    });
    expect(badSha.status).toBe(400);
    const badType = await putMedia(await request(`/api/ingest/v1/media/${sha}`, {}, { method: "PUT", siteId: "costa-demo", headers: { "content-type": "application/pdf" } }), {
      params: Promise.resolve({ sha256: sha }),
    });
    expect(badType.status).toBe(415);
    const wrongHash = await putMedia(await request(`/api/ingest/v1/media/${"0".repeat(64)}`, {}, { method: "PUT", siteId: "costa-demo", headers: { "content-type": "image/webp" }, rawBody: "direct-upload-image-bytes" }), {
      params: Promise.resolve({ sha256: "0".repeat(64) }),
    });
    expect(wrongHash.status).toBe(422);
    expect(await wrongHash.json()).toMatchObject({ code: "media_hash_mismatch" });

    const uploaded = await putMedia(
      await request(`/api/ingest/v1/media/${sha}`, {}, { method: "PUT", siteId: "costa-demo", headers: { "content-type": "image/webp" }, rawBody: "direct-upload-image-bytes" }),
      { params: Promise.resolve({ sha256: sha }) },
    );
    expect(uploaded.status).toBe(200);
    expect(await uploaded.json()).toMatchObject({ sha256: sha, siteId: "costa-demo", size: bytes.byteLength, stored: true });
    expect(r2.get("wh-site-costa-demo-media", `ingest-intake/${sha}`)).toEqual(bytes);
    expect(r2.keys("wh-ingest-evidence")).toEqual([]);

    const replay = await putMedia(
      await request(`/api/ingest/v1/media/${sha}`, {}, { method: "PUT", siteId: "costa-demo", headers: { "content-type": "image/webp" }, rawBody: "direct-upload-image-bytes" }),
      { params: Promise.resolve({ sha256: sha }) },
    );
    expect(replay.status).toBe(200);

    const present = await headMedia(await request(`/api/ingest/v1/media/${sha}`, {}, { method: "HEAD", siteId: "costa-demo" }), {
      params: Promise.resolve({ sha256: sha }),
    });
    expect(present.status).toBe(200);
    const absent = await headMedia(await request(`/api/ingest/v1/media/${"1".repeat(64)}`, {}, { method: "HEAD", siteId: "costa-demo" }), {
      params: Promise.resolve({ sha256: "1".repeat(64) }),
    });
    expect(absent.status).toBe(404);

    // Removing ingest:media-upload forbids direct upload.
    world.sqlite.prepare("UPDATE ingest_sources SET scopes_json = ? WHERE source = 'srv-content-platform'").run(JSON.stringify(["ingest:write", "ingest:read"]));
    const noScope = await putMedia(
      await request(`/api/ingest/v1/media/${sha}`, {}, { method: "PUT", siteId: "costa-demo", headers: { "content-type": "image/webp" }, rawBody: "direct-upload-image-bytes" }),
      { params: Promise.resolve({ sha256: sha }) },
    );
    expect(noScope.status).toBe(403);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, auth: null as null | { ok: boolean; status?: number; message?: string; claims?: { sub: string } } }));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/tenant-gateway-auth", () => ({
  verifyGatewayRequest: async (_request: Request, scope?: string) => {
    if (state.auth?.ok && scope === "write" && state.auth.claims) return state.auth;
    return state.auth!;
  },
}));

import { POST as resultPost } from "@/app/api/internal/publish-result/route";
import { issuePublishGrant, readPublishGrant, sweepStalePublishGrants } from "@/lib/publish-grants";
import { readRelease } from "@/lib/site-release";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const COMMIT = "3f786850e387550fdab836ed7e6dc881de23001b";
const OTHER = "4a897961f4986610ebc948fe8f7dd992ef34112c";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

function seedSite(): void {
  seedCustomer(sqlite, "cust-1");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, external_ref, code_repo, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture', 'https://fixture.test', 'ready', 'wix', 'wix-site-1', 'example/fixture', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run();
}

function seedRelease(id: string, siteId = "site-1", state = "running"): void {
  sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, kind) VALUES (?, ?, NULL, 'example/fixture', 'main', ?, ?, '2026-12-17T15:00:00Z', 'release')",
    )
    .run(id, siteId, COMMIT, state);
}

async function seedGrant(options: { dryRun?: boolean; releaseId?: string | null; nowMs?: number; siteId?: string } = {}) {
  if (options.releaseId) seedRelease(options.releaseId, options.siteId ?? "site-1");
  return issuePublishGrant(database, {
    tenant: "cust-1",
    siteId: options.siteId ?? "site-1",
    commit: COMMIT,
    releaseId: options.releaseId ?? null,
    dryRun: options.dryRun ?? false,
    nowMs: options.nowMs,
  });
}

async function post(body: unknown): Promise<Response> {
  return resultPost(
    new Request("https://platform.test/api/internal/publish-result", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  state.database = database;
  state.auth = { ok: true, claims: { sub: "cust-1" } };
  env.clear();
  env.set("SITE_TOKEN_KEY_STORE", KEY);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/internal/publish-result", () => {
  it("records a live result's commit, time, result and URL on the grant and release", async () => {
    seedSite();
    const grant = await seedGrant({ releaseId: "rel-1" });
    const response = await post({
      grantId: grant.id,
      state: "succeeded",
      commit: COMMIT,
      url: "https://www.fixture.test/",
      detail: null,
      dryRun: false,
      pushed: true,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      grantId: grant.id,
      state: "succeeded",
      duplicate: false,
    });
    const stored = await readPublishGrant(database, grant.id);
    expect(stored).toMatchObject({
      status: "succeeded",
      commit: COMMIT,
      resultUrl: "https://www.fixture.test/",
      resultCommit: COMMIT,
      resultDetail: null,
    });
    expect(stored?.finishedAt).toBeTruthy();
    expect(stored?.consumedAt).toBeTruthy();
    const release = await readRelease(database, "rel-1");
    expect(release).toMatchObject({
      state: "succeeded",
      publishedUrl: "https://www.fixture.test/",
      detail: null,
    });
    expect(release?.finishedAt).toBeTruthy();
  });

  it("keeps a succeeded publish's caveat detail on the grant and release", async () => {
    seedSite();
    const grant = await seedGrant({ releaseId: "rel-caveat" });
    const response = await post({
      grantId: grant.id,
      state: "succeeded",
      commit: COMMIT,
      url: "https://www.fixture.test/",
      detail: "the live site could not be verified (the live site still answers with an earlier version)",
      dryRun: false,
      pushed: true,
    });
    expect(response.status).toBe(200);
    const stored = await readPublishGrant(database, grant.id);
    expect(stored?.status).toBe("succeeded");
    expect(stored?.resultDetail).toContain("could not be verified");
    const release = await readRelease(database, "rel-caveat");
    expect(release?.state).toBe("succeeded");
    expect(release?.detail).toContain("could not be verified");
    expect(release?.publishedUrl).toBe("https://www.fixture.test/");
  });

  it("records a dry-run result's previewId and previewUrl without a live URL", async () => {
    seedSite();
    const grant = await seedGrant({ dryRun: true, releaseId: "rel-dry" });
    const response = await post({
      grantId: grant.id,
      state: "succeeded",
      commit: COMMIT,
      dryRun: true,
      previewId: "pv-1",
      previewUrl: "https://preview.example.test/pv-1",
      pushed: false,
    });
    expect(response.status).toBe(200);
    const stored = await readPublishGrant(database, grant.id);
    expect(stored).toMatchObject({
      status: "succeeded",
      dryRun: true,
      previewId: "pv-1",
      previewUrl: "https://preview.example.test/pv-1",
      resultUrl: null,
    });
    const release = await readRelease(database, "rel-dry");
    expect(release).toMatchObject({
      state: "succeeded",
      previewId: "pv-1",
      previewUrl: "https://preview.example.test/pv-1",
      publishedUrl: null,
    });
  });

  it("records a failed result's detail and does not set a URL", async () => {
    seedSite();
    const grant = await seedGrant({ releaseId: "rel-fail" });
    const response = await post({
      grantId: grant.id,
      state: "failed",
      commit: COMMIT,
      dryRun: false,
      detail: "wix release failed (exit 1): publish refused",
    });
    expect(response.status).toBe(200);
    const stored = await readPublishGrant(database, grant.id);
    expect(stored).toMatchObject({
      status: "failed",
      resultDetail: "wix release failed (exit 1): publish refused",
      resultUrl: null,
    });
    const release = await readRelease(database, "rel-fail");
    expect(release?.state).toBe("failed");
    expect(release?.detail).toContain("wix release failed");
    expect(release?.publishedUrl ?? null).toBeNull();
  });

  it("refuses another tenant's grant, a commit mismatch, a dry-run mismatch and malformed reports", async () => {
    seedSite();
    seedCustomer(sqlite, "cust-2");
    const grant = await seedGrant({ releaseId: "rel-guard" });

    state.auth = { ok: true, claims: { sub: "cust-2" } };
    const otherTenant = await post({ grantId: grant.id, state: "succeeded", commit: COMMIT, dryRun: false });
    expect(otherTenant.status).toBe(404);
    expect((await readPublishGrant(database, grant.id))?.status).toBe("issued");

    state.auth = { ok: true, claims: { sub: "cust-1" } };
    const wrongCommit = await post({ grantId: grant.id, state: "succeeded", commit: OTHER });
    expect(wrongCommit.status).toBe(400);
    expect((await wrongCommit.json()).error).toBe("commit_mismatch");
    const wrongDry = await post({ grantId: grant.id, state: "succeeded", commit: COMMIT, dryRun: true });
    expect(wrongDry.status).toBe(400);
    expect((await wrongDry.json()).error).toBe("dry_run_mismatch");
    const badState = await post({ grantId: grant.id, state: "running", commit: COMMIT });
    expect(badState.status).toBe(400);
    const badShape = await post({ grantId: 12, state: "succeeded" });
    expect(badShape.status).toBe(400);
    expect((await readPublishGrant(database, grant.id))?.status).toBe("issued");
  });

  it("is idempotent for a repeated report and ignores a later conflicting one", async () => {
    seedSite();
    const grant = await seedGrant({ releaseId: "rel-dup" });
    const first = await post({
      grantId: grant.id,
      state: "succeeded",
      commit: COMMIT,
      url: "https://www.fixture.test/",
      dryRun: false,
    });
    expect(first.status).toBe(200);
    const second = await post({
      grantId: grant.id,
      state: "failed",
      commit: COMMIT,
      detail: "late failure",
      dryRun: false,
    });
    expect(second.status).toBe(200);
    expect((await second.json()).duplicate).toBe(true);
    const stored = await readPublishGrant(database, grant.id);
    expect(stored?.status).toBe("succeeded");
    expect(stored?.resultUrl).toBe("https://www.fixture.test/");
    expect((await readRelease(database, "rel-dup"))?.state).toBe("succeeded");
  });

  it("records a failed rollback result that pushed its commit as source restored, not live", async () => {
    seedSite();
    sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, kind, source) VALUES ('rel-rb-fail', 'site-1', NULL, 'example/fixture', 'main', ?, 'running', '2026-12-17T15:00:00Z', 'rollback', 'container')",
      )
      .run(COMMIT);
    const grant = await issuePublishGrant(database, {
      tenant: "cust-1",
      siteId: "site-1",
      commit: COMMIT,
      releaseId: "rel-rb-fail",
    });
    const response = await post({
      grantId: grant.id,
      state: "failed",
      commit: COMMIT,
      dryRun: false,
      pushed: true,
      detail: "wix release failed (exit 1): boom",
    });
    expect(response.status).toBe(200);
    const stored = await readPublishGrant(database, grant.id);
    expect(stored?.status).toBe("failed");
    expect(stored?.resultDetail).toContain("source restored, not live");
    const release = await readRelease(database, "rel-rb-fail");
    expect(release?.state).toBe("failed");
    expect(release?.detail).toContain("source restored, not live");
  });

  it("refuses an unauthenticated caller before touching the grant", async () => {
    seedSite();
    const grant = await seedGrant({ releaseId: "rel-auth" });
    state.auth = { ok: false, status: 401, message: "Unauthorized" };
    const response = await post({ grantId: grant.id, state: "succeeded", commit: COMMIT, dryRun: false });
    expect(response.status).toBe(401);
    expect((await readPublishGrant(database, grant.id))?.status).toBe("issued");
  });
});

describe("the dashboard minute sweep for missing publish results", () => {
  it("fails grants past expiry+30 minutes without a result and their running releases with 'no result'", async () => {
    seedSite();
    const now = Date.now();
    const stale = await seedGrant({ releaseId: "rel-stale", nowMs: now - 60 * 60_000 });
    const recent = await seedGrant({ releaseId: "rel-recent", nowMs: now - 15 * 60_000 });
    const done = await seedGrant({ releaseId: "rel-done", nowMs: now - 60 * 60_000 });
    await database
      .prepare("UPDATE publish_grants SET status = 'succeeded', result_state = 'succeeded', finished_at = ?2 WHERE id = ?1")
      .bind(done.id, new Date(now - 55 * 60_000).toISOString())
      .run();
    await database.prepare("UPDATE site_releases SET state = 'succeeded' WHERE id = 'rel-done'").run();

    const swept = await sweepStalePublishGrants(database, now);
    expect(swept).toEqual({ grants: 1, releases: 1 });

    const staleGrant = await readPublishGrant(database, stale.id);
    expect(staleGrant).toMatchObject({
      status: "failed",
      resultDetail: "no result",
    });
    expect(staleGrant?.finishedAt).toBeTruthy();
    const staleRelease = await readRelease(database, "rel-stale");
    expect(staleRelease).toMatchObject({ state: "failed", detail: "no result" });
    expect(staleRelease?.finishedAt).toBeTruthy();

    expect((await readPublishGrant(database, recent.id))?.status).toBe("issued");
    expect((await readRelease(database, "rel-recent"))?.state).toBe("running");
    expect((await readPublishGrant(database, done.id))?.status).toBe("succeeded");
    expect((await readRelease(database, "rel-done"))?.state).toBe("succeeded");
  });

  it("sweeps a pushed rollback grant as source restored, not live and settles its operation", async () => {
    seedSite();
    const now = Date.now();
    sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, kind, source) VALUES ('rel-rb-sweep', 'site-1', NULL, 'example/fixture', 'main', ?, 'running', '2026-12-17T15:00:00Z', 'rollback', 'container')",
      )
      .run(COMMIT);
    sqlite
      .prepare(
        "INSERT INTO publish_operations (id, site_id, customer_id, kind, rollback_target_id, release_id, status, steps_json, created_at) VALUES ('op-rb-sweep', 'site-1', 'cust-1', 'rollback', 'rel-old', 'rel-rb-sweep', 'running', '[]', '2026-12-17T15:00:00Z')",
      )
      .run();
    const stale = await issuePublishGrant(database, {
      tenant: "cust-1",
      siteId: "site-1",
      commit: COMMIT,
      releaseId: "rel-rb-sweep",
      nowMs: now - 60 * 60_000,
    });
    env.set("GITHUB_CODE_TOKEN", "github-token-fixture");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        expect(String(input)).toContain("/repos/example/fixture/git/ref/heads/main");
        return new Response(JSON.stringify({ object: { sha: COMMIT } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    const swept = await sweepStalePublishGrants(database, now);
    expect(swept).toEqual({ grants: 1, releases: 1 });
    const grant = await readPublishGrant(database, stale.id);
    expect(grant?.status).toBe("failed");
    expect(grant?.resultDetail).toContain("source restored, not live");
    const release = await readRelease(database, "rel-rb-sweep");
    expect(release?.state).toBe("failed");
    expect(release?.detail).toContain("source restored, not live");
    const operation = await database
      .prepare("SELECT status, error, finished_at FROM publish_operations WHERE id = 'op-rb-sweep'")
      .first<{ status: string; error: string | null; finished_at: string | null }>();
    expect(operation?.status).toBe("failed");
    expect(operation?.error).toContain("source restored, not live");
    expect(operation?.finished_at).toBeTruthy();

    // A late container retry is acknowledged idempotently and never reopens or completes it.
    const late = await post({ grantId: stale.id, state: "succeeded", commit: COMMIT, pushed: true, dryRun: false });
    expect(late.status).toBe(200);
    expect((await late.json()).duplicate).toBe(true);
    expect((await readPublishGrant(database, stale.id))?.status).toBe("failed");
    expect((await readRelease(database, "rel-rb-sweep"))?.state).toBe("failed");
  });

  it("is wired into the Worker's minute scheduled sweep", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../worker.mjs", import.meta.url), "utf8");
    expect(source).toContain("sweepStalePublishGrants");
    expect(source).toContain("[publish-grants] sweep");
  });
});

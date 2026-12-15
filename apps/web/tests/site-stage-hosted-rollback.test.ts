import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteRow } from "@/lib/sites";
import { readRelease, previousRelease, refreshRelease, type SiteRelease } from "@/lib/site-release";
import { rollbackRelease } from "@/lib/site-stage";
import { activePublishOperationForSite, createPublishOperation, readPublishOperation, runPublishOperation } from "@/lib/publish-operations";
import { frontRunName } from "@/lib/front-dispatch";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Hosted EmDash rollback: the restored tree is committed to the site repository's `main`, then the
 * platform's protected `build.yml` is dispatched with an exact signed approval. The site repository
 * has no release workflow of its own, so a rollback must never ask it for one. Duplicate and
 * concurrent presses are refused before any repository write or dispatch.
 */

const PLATFORM = "weareheadless/headless-platform";
const REPO = "weareheadless/fixture-site";
const OLD_SHA = "1111111111111111111111111111111111111111";
const LIVE_SHA = "2222222222222222222222222222222222222222";
const TARGET_TREE = "3333333333333333333333333333333333333333";
const HEAD_SHA = "4444444444444444444444444444444444444444";
const ROLLBACK_SHA = "5555555555555555555555555555555555555555";
const OTHER_TREE = "6666666666666666666666666666666666666666";

const site = {
  id: "site-h",
  customer_id: "tenant-a",
  url: "https://fixture.invalid",
  status: "ready",
  provider: "emdash",
  code_repo: REPO,
} as unknown as SiteRow;

type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let publicKey: CryptoKey;

function respond(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Route = (call: Call) => Response | Promise<Response> | undefined;

function world(routes: Route[]) {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-h', 'tenant-a', 'https://fixture.invalid', 'ready', 'emdash', ?)")
    .run(REPO);
  sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, finished_at, kind) VALUES ('rel-old', 'site-h', NULL, ?, 'main', ?, 'succeeded', 'owner', '2026-12-09T10:00:00Z', '2026-12-09T10:03:00Z', 'release')",
    )
    .run(PLATFORM, OLD_SHA);
  sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, run_id, run_url, state, requested_by, created_at, finished_at, kind) VALUES ('rel-live', 'site-h', NULL, ?, 'main', ?, '42', ?, 'succeeded', 'owner', '2026-12-10T15:00:00Z', '2026-12-10T15:04:00Z', 'release')",
    )
    .run(PLATFORM, LIVE_SHA, `https://github.com/${PLATFORM}/actions/runs/42`);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = {
        method: init?.method ?? "GET",
        url: String(input),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      };
      calls.push(call);
      for (const route of routes) {
        const answered = await route(call);
        if (answered) return answered;
      }
      throw new Error(`unexpected request: ${call.method} ${call.url}`);
    }),
  );
  return { database, sqlite };
}

function hostedSuccessRoutes(dispatch: { status: number; body?: unknown } = {
  status: 200,
  body: { workflow_run_id: 9876, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/9876` },
}): Route[] {
  return [
    (call) =>
      call.url.endsWith(`/repos/${REPO}/git/commits/${OLD_SHA}`)
        ? respond(200, { sha: OLD_SHA, tree: { sha: TARGET_TREE } })
        : undefined,
    (call) => (call.url.endsWith(`/repos/${REPO}/git/ref/heads/main`) ? respond(200, { object: { sha: HEAD_SHA } }) : undefined),
    (call) =>
      call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`)
        ? respond(201, { sha: ROLLBACK_SHA, tree: { sha: TARGET_TREE } })
        : undefined,
    (call) =>
      call.url.endsWith(`/repos/${REPO}/git/commits/${ROLLBACK_SHA}`)
        ? respond(200, { sha: ROLLBACK_SHA, tree: { sha: TARGET_TREE } })
        : undefined,
    (call) =>
      call.method === "PATCH" && call.url.endsWith(`/repos/${REPO}/git/refs/heads/main`)
        ? respond(200, { object: { sha: ROLLBACK_SHA } })
        : undefined,
    (call) =>
      call.method === "POST" && call.url.startsWith(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/dispatches`)
        ? respond(dispatch.status, dispatch.body)
        : undefined,
  ];
}

function decodePart(token: string, index: number): Record<string, unknown> {
  const part = token.split(".")[index]!;
  const binary = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
  return JSON.parse(binary) as Record<string, unknown>;
}

function decodeBytes(value: string): Uint8Array {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

beforeEach(async () => {
  calls = [];
  process.env.GITHUB_CODE_TOKEN = "test-token";
  process.env.GITHUB_PLATFORM_REPO = PLATFORM;
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  publicKey = pair.publicKey;
  process.env.SITE_SIGNING_JWK = JSON.stringify({ ...privateJwk, kid: "hosted-rollback-test" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GITHUB_CODE_TOKEN;
  delete process.env.GITHUB_PLATFORM_REPO;
  delete process.env.SITE_SIGNING_JWK;
});

describe("hosted rollback through the protected platform workflow", () => {
  it("restores the exact target tree on site main and dispatches the platform workflow with a valid signed approval", async () => {
    const { database, sqlite } = world(hostedSuccessRoutes());
    const target = (await readRelease(database, "rel-old"))!;

    const { release, error } = await rollbackRelease(database, site, target, "operator");

    expect(error).toBeNull();
    expect(release).toMatchObject({
      kind: "rollback",
      restores: "rel-old",
      repo: PLATFORM,
      branch: "main",
      sha: ROLLBACK_SHA,
      runId: "9876",
      runUrl: `https://github.com/${PLATFORM}/actions/runs/9876`,
      state: "dispatched",
      reviewId: null,
    });

    const commit = calls.find((call) => call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`));
    expect(commit?.body).toMatchObject({ tree: TARGET_TREE, parents: [HEAD_SHA] });
    const moved = calls.find((call) => call.method === "PATCH" && call.url.endsWith(`/repos/${REPO}/git/refs/heads/main`));
    expect(moved?.body).toMatchObject({ sha: ROLLBACK_SHA, force: false });

    // Never ask the site repository for a workflow it does not own.
    expect(calls.some((call) => call.url.includes(`/repos/${REPO}/actions/workflows/build.yml`))).toBe(false);
    const dispatch = calls.find((call) => call.method === "POST" && call.url.includes(`/repos/${PLATFORM}/actions/workflows/build.yml/dispatches`));
    expect(dispatch?.url).toBe(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/dispatches?return_run_details=true`);
    const inputs = dispatch?.body?.inputs as Record<string, unknown>;
    expect(Object.keys(inputs).sort()).toEqual(["approval", "repo", "sha", "site", "tree"]);
    expect(inputs).toMatchObject({ site: "site-h", repo: REPO, sha: ROLLBACK_SHA, tree: TARGET_TREE });

    // The approval is a real ES256 JWT for exactly this dispatch.
    const approval = String(inputs.approval);
    const [header, payload, signature] = approval.split(".");
    expect(decodePart(approval, 0)).toMatchObject({ alg: "ES256", kid: "hosted-rollback-test" });
    expect(decodePart(approval, 1)).toMatchObject({
      aud: "front-release",
      iss: "weareheadless-dashboard",
      site: "site-h",
      repo: REPO,
      sha: ROLLBACK_SHA,
      tree: TARGET_TREE,
    });
    expect(decodePart(approval, 1).exp as number).toBeGreaterThan(decodePart(approval, 1).iat as number);
    const verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      decodeBytes(signature!),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    expect(verified).toBe(true);

    const stored = sqlite
      .prepare("SELECT repo, branch, sha, run_id, run_url, state, kind, restores, review_id FROM site_releases WHERE id = ?")
      .get(release!.id) as Record<string, unknown>;
    expect(stored).toEqual({
      repo: PLATFORM,
      branch: "main",
      sha: ROLLBACK_SHA,
      run_id: "9876",
      run_url: `https://github.com/${PLATFORM}/actions/runs/9876`,
      state: "dispatched",
      kind: "rollback",
      restores: "rel-old",
      review_id: null,
    });
    const operation = sqlite
      .prepare("SELECT status, error, release_id FROM publish_operations WHERE release_id = ?")
      .get(release!.id) as { status: string; error: string | null; release_id: string };
    // Dispatch is not success: the operation stays active until the release watcher verifies it live.
    expect(operation).toEqual({ status: "running", error: null, release_id: release!.id });
  });

  it("refuses a hosted rollback before any site write when the platform precondition is not met", async () => {
    const { database, sqlite } = world([]);
    delete process.env.GITHUB_PLATFORM_REPO;
    const target = (await readRelease(database, "rel-old"))!;

    const { release, error } = await rollbackRelease(database, site, target, "operator");

    expect(release).toBeNull();
    expect(error).toContain("GITHUB_PLATFORM_REPO");
    expect(calls).toEqual([]);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(0);
    const operations = sqlite.prepare("SELECT status, error FROM publish_operations").all() as { status: string; error: string | null }[];
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({ status: "failed" });
    expect(operations[0]!.error).toContain("GITHUB_PLATFORM_REPO");
  });

  it("refuses when the restored commit's tree is not the exact target tree, without moving main or dispatching", async () => {
    const { database, sqlite } = world([
      (call) => (call.url.endsWith(`/repos/${REPO}/git/commits/${OLD_SHA}`) ? respond(200, { sha: OLD_SHA, tree: { sha: TARGET_TREE } }) : undefined),
      (call) => (call.url.endsWith(`/repos/${REPO}/git/ref/heads/main`) ? respond(200, { object: { sha: HEAD_SHA } }) : undefined),
      (call) =>
        call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`)
          ? respond(201, { sha: ROLLBACK_SHA })
          : undefined,
      (call) => (call.url.endsWith(`/repos/${REPO}/git/commits/${ROLLBACK_SHA}`) ? respond(200, { sha: ROLLBACK_SHA, tree: { sha: OTHER_TREE } }) : undefined),
    ]);
    const target = (await readRelease(database, "rel-old"))!;

    const { release, error } = await rollbackRelease(database, site, target, "operator");

    expect(release).toBeNull();
    expect(error).toContain("exact tree");
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
    expect(calls.some((call) => call.url.includes("/dispatches"))).toBe(false);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(0);
  });

  it("records honest failure and no live rollback when the platform dispatch is refused after the code move", async () => {
    const { database, sqlite } = world(
      hostedSuccessRoutes({ status: 422, body: { message: "Resource not accessible by integration" } }),
    );
    const target = (await readRelease(database, "rel-old"))!;

    const { release, error } = await rollbackRelease(database, site, target, "operator");

    expect(release).toBeNull();
    expect(error).toContain("refused");
    expect(error).toContain("restored");
    expect(error).toContain("not deployed");
    expect(error).toContain("Resource not accessible by integration");
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(0);
    // The target release is still present and restorable.
    expect((await readRelease(database, "rel-old"))?.sha).toBe(OLD_SHA);
    const failure = sqlite
      .prepare("SELECT status, error FROM publish_operations ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get() as { status: string; error: string | null };
    expect(failure.status).toBe("failed");
    expect(failure.error).toContain("Resource not accessible by integration");
  });

  it("refuses a duplicate rollback while another publish operation is active", async () => {
    const { database, sqlite } = world([]);
    sqlite
      .prepare(
        "INSERT INTO publish_operations (id, site_id, customer_id, status, steps_json, requested_by, created_at) VALUES ('op-active', 'site-h', 'tenant-a', 'running', '[]', 'owner', '2026-12-14T00:00:00Z')",
      )
      .run();
    const target = (await readRelease(database, "rel-old"))!;

    const { release, error } = await rollbackRelease(database, site, target, "operator");

    expect(release).toBeNull();
    expect(error).toContain("already running");
    expect(calls).toEqual([]);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(0);
  });

  it("refuses duplicate concurrent presses and dispatches exactly once", async () => {
    const { database, sqlite } = world([
      ...hostedSuccessRoutes(),
      (call) =>
        call.method === "POST" && call.url.includes("/dispatches")
          ? new Promise<Response>((resolve) => setTimeout(() => resolve(respond(200, {
              workflow_run_id: 9876,
              run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/9876`,
            })), 5))
          : undefined,
    ]);
    const target = (await readRelease(database, "rel-old"))!;

    const [first, second] = await Promise.all([
      rollbackRelease(database, site, target, "operator"),
      rollbackRelease(database, site, target, "operator"),
    ]);

    const successes = [first, second].filter((result) => result.release);
    const refusals = [first, second].filter((result) => result.error);
    expect(successes).toHaveLength(1);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]!.error).toMatch(/already running|rollback/i);
    expect(calls.filter((call) => call.method === "POST" && call.url.includes("/dispatches"))).toHaveLength(1);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(1);
  });

  it("refuses a new rollback while a previous rollback release is still building", async () => {
    const { database, sqlite } = world(hostedSuccessRoutes());
    const target = (await readRelease(database, "rel-old"))!;
    const started = await rollbackRelease(database, site, target, "operator");
    expect(started.error).toBeNull();
    calls = [];

    const again = await rollbackRelease(database, site, target, "operator");

    expect(again.release).toBeNull();
    expect(again.error).toContain("rollback is already running");
    expect(calls).toEqual([]);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(1);
  });

  it("keeps the previous verified release and its target available after a hosted rollback", async () => {
    const { database, sqlite } = world(hostedSuccessRoutes());
    const live = (await readRelease(database, "rel-live"))!;
    const target = await previousRelease(database, "site-h", live);
    expect(target?.id).toBe("rel-old");

    const { release, error } = await rollbackRelease(database, site, target!, "operator");
    expect(error).toBeNull();
    expect(release?.restores).toBe("rel-old");

    // The target row itself is retained, unchanged.
    const old = (await readRelease(database, "rel-old"))!;
    expect(old).toMatchObject({ id: "rel-old", sha: OLD_SHA, state: "succeeded" });
    // While the rollback is building, the verified live release is still the latest succeeded one.
    expect((await previousRelease(database, "site-h", live))?.id).toBe("rel-old");
    // Once the rollback went live, rolling back the rollback returns to the release before it.
    sqlite
      .prepare("UPDATE site_releases SET state = 'succeeded', finished_at = '2026-12-14T00:10:00Z' WHERE id = ?")
      .run(release!.id);
    const succeededRollback = (await readRelease(database, release!.id))!;
    expect((await previousRelease(database, "site-h", succeededRollback))?.id).toBe("rel-live");
  });

  it("recovers the same restore commit and exact run after a lost dispatch response, staying busy and refusing duplicate clicks", async () => {
    let platformPost = 0;
    let loseDispatch = true;
    const run = {
      id: 9876,
      event: "workflow_dispatch",
      path: ".github/workflows/build.yml",
      head_branch: "main",
      display_title: frontRunName({ site: "site-h", sha: ROLLBACK_SHA, tree: TARGET_TREE }),
      created_at: new Date().toISOString(),
      status: "queued",
      conclusion: null,
      html_url: `https://github.com/${PLATFORM}/actions/runs/9876`,
      head_sha: "platform-main-head",
    };
    const { database, sqlite } = world([]);
    const target = (await readRelease(database, "rel-old"))!;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const call: Call = {
          method: init?.method ?? "GET",
          url: String(input),
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
        };
        calls.push(call);
        if (call.method === "POST" && call.url.startsWith(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/dispatches`)) {
          platformPost += 1;
          if (loseDispatch) throw new Error("network reset after dispatch");
          return respond(200, { workflow_run_id: 9876, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/9876` });
        }
        if (call.url.startsWith(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/runs?`)) {
          return respond(200, { workflow_runs: [run] });
        }
        for (const route of hostedSuccessRoutes()) {
          const answered = await route(call);
          if (answered) return answered;
        }
        throw new Error(`unexpected request: ${call.method} ${call.url}`);
      }),
    );

    const first = await rollbackRelease(database, site, target, "operator");
    expect(first.release).toBeNull();
    expect(first.error).toContain("was restored");
    expect(first.error).toContain("could not be confirmed");
    expect(first.operationId).toBeTruthy();
    expect(platformPost).toBe(1);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`))).toHaveLength(1);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(0);

    // The unknown result keeps the site busy: another rollback and a competing publish are refused.
    const busyOperation = await activePublishOperationForSite(database, "site-h");
    expect(busyOperation).toMatchObject({ id: first.operationId, status: "running" });
    calls = [];
    const duplicateOnce = await rollbackRelease(database, site, target, "operator");
    const duplicateTwice = await rollbackRelease(database, site, target, "operator");
    expect(duplicateOnce.release).toBeNull();
    expect(duplicateOnce.error).toContain("rollback is already running");
    expect(duplicateTwice.error).toContain("rollback is already running");
    const competing = await createPublishOperation(database, site, { requestedBy: "other" });
    expect(competing.operation).toBeNull();
    expect(competing.error).toMatch(/already running/i);
    expect(calls).toEqual([]);

    // Restart: the same operation claims again, restores nothing new and reconciles the exact run.
    loseDispatch = false;
    const restarted = await runPublishOperation(database, first.operationId!, { enqueue: async () => undefined });
    expect(restarted?.status).toBe("running");
    expect(platformPost).toBe(1);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    expect(calls.filter((call) => call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`))).toHaveLength(0);
    expect(calls.filter((call) => call.method === "POST" && call.url.includes("/dispatches"))).toHaveLength(0);
    expect(calls.some((call) => call.url.includes(`/actions/workflows/build.yml/runs?`))).toBe(true);
    const releases = sqlite.prepare("SELECT id, sha, run_id, state, kind, restores FROM site_releases WHERE kind = 'rollback'").all() as { id: string; sha: string; run_id: string; state: string; kind: string; restores: string }[];
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ sha: ROLLBACK_SHA, run_id: "9876", state: "dispatched", kind: "rollback", restores: "rel-old" });
    expect(restarted?.releaseId).toBe(releases[0]!.id);
  });

  it("ignores an unrelated workflow run when reconciling an uncertain rollback dispatch and never sends a second dispatch", async () => {
    let platformPosts = 0;
    let runs: unknown[] = [
      {
        id: 555,
        event: "workflow_dispatch",
        path: ".github/workflows/build.yml",
        head_branch: "main",
        display_title: frontRunName({ site: "site-other", sha: ROLLBACK_SHA, tree: TARGET_TREE }),
        created_at: new Date().toISOString(),
        status: "completed",
        conclusion: "success",
        html_url: `https://github.com/${PLATFORM}/actions/runs/555`,
        head_sha: "platform-main-head",
      },
    ];
    const { database, sqlite } = world([]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const call: Call = {
          method: init?.method ?? "GET",
          url: String(input),
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
        };
        calls.push(call);
        if (call.method === "POST" && call.url.startsWith(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/dispatches`)) {
          platformPosts += 1;
          throw new Error("dispatch response lost");
        }
        if (call.url.startsWith(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/runs?`)) {
          return respond(200, { workflow_runs: runs });
        }
        for (const route of hostedSuccessRoutes()) {
          const answered = await route(call);
          if (answered) return answered;
        }
        throw new Error(`unexpected request: ${call.method} ${call.url}`);
      }),
    );
    const old = (await readRelease(database, "rel-old"))!;
    const first = await rollbackRelease(database, site, old, "operator");
    expect(first.release).toBeNull();
    expect(platformPosts).toBe(1);
    calls = [];

    // The only listed run belongs to another site: it is not this rollback's run.
    const retry = await runPublishOperation(database, first.operationId!, { enqueue: async () => undefined });
    expect(retry?.status).toBe("running");
    expect(retry?.releaseId).toBeNull();
    expect(retry?.error).toContain("listed no run");
    expect(platformPosts).toBe(1);
    expect(calls.some((call) => call.method === "POST" && call.url.includes("/dispatches"))).toBe(false);
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(0);
  });

  it("fails the operation when the rollback build fails and succeeds it only when the release is verified live", async () => {
    let runStatus: "failure" | "success" = "failure";
    const { database, sqlite } = world([
      ...hostedSuccessRoutes(),
      (call) =>
        call.url.endsWith(`/repos/${PLATFORM}/actions/runs/9876`)
          ? respond(200, {
              id: 9876,
              status: "completed",
              conclusion: runStatus,
              html_url: `https://github.com/${PLATFORM}/actions/runs/9876`,
              head_sha: "platform-main-head",
            })
          : undefined,
      (call) =>
        call.url.endsWith(`/repos/${PLATFORM}/actions/runs/9876/jobs`)
          ? respond(200, { jobs: [{ steps: [{ name: "Build front", conclusion: "failure" }] }] })
          : undefined,
    ]);
    const target = (await readRelease(database, "rel-old"))!;
    const started = await rollbackRelease(database, site, target, "operator");
    expect(started.error).toBeNull();
    expect(started.release?.state).toBe("dispatched");
    const waiting = await readPublishOperation(database, started.operationId!);
    expect(waiting?.status).toBe("running");
    expect(waiting?.finishedAt).toBeNull();

    await refreshRelease(database, (await readRelease(database, started.release!.id))!);
    const failed = await readPublishOperation(database, started.operationId!);
    expect(failed?.status).toBe("failed");
    expect(failed?.error).toContain('The build failed at "Build front".');
    expect(failed?.finishedAt).not.toBeNull();
    expect((await readRelease(database, started.release!.id))?.state).toBe("failed");
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(1);

    // A verified successful rollback through the same watcher settles its operation successfully.
    runStatus = "success";
    const secondWorld = world([
      ...hostedSuccessRoutes(),
      (call) =>
        call.url.endsWith(`/repos/${PLATFORM}/actions/runs/9876`)
          ? respond(200, {
              id: 9876,
              status: "completed",
              conclusion: "success",
              html_url: `https://github.com/${PLATFORM}/actions/runs/9876`,
              head_sha: "platform-main-head",
            })
          : undefined,
    ]);
    const target2 = (await readRelease(secondWorld.database, "rel-old"))!;
    const second = await rollbackRelease(secondWorld.database, site, target2, "operator");
    expect(second.error).toBeNull();
    await refreshRelease(secondWorld.database, (await readRelease(secondWorld.database, second.release!.id))!);
    const succeeded = await readPublishOperation(secondWorld.database, second.operationId!);
    expect(succeeded?.status).toBe("succeeded");
    expect(succeeded?.error).toBeNull();
    expect(succeeded?.finishedAt).not.toBeNull();
  });


  it("resumes after main already moved without a second restore commit or move, dispatching once with the same commit", async () => {
    const { database, sqlite } = world(hostedSuccessRoutes());
    const createdAt = "2026-12-14T12:00:00Z";
    sqlite
      .prepare(
        "INSERT INTO publish_operations (id, site_id, customer_id, kind, rollback_target_id, status, steps_json, requested_by, created_at) VALUES ('op-resume', 'site-h', 'tenant-a', 'rollback', 'rel-old', 'running', ?, 'operator', ?)",
      )
      .run(
        JSON.stringify([
          {
            name: "rollback:commit",
            status: "succeeded",
            attempt: 1,
            detail: null,
            outcome: { sha: ROLLBACK_SHA, tree: TARGET_TREE, parent: HEAD_SHA },
            retryable: true,
            updatedAt: createdAt,
          },
          {
            name: "rollback:move",
            status: "succeeded",
            attempt: 1,
            detail: null,
            outcome: { sha: ROLLBACK_SHA, previousHead: HEAD_SHA, moved: true },
            retryable: true,
            updatedAt: createdAt,
          },
        ]),
        createdAt,
      );
    const watchers: unknown[] = [];
    const done = await runPublishOperation(database, "op-resume", {
      enqueue: async (job) => {
        watchers.push(job);
      },
    });
    expect(done?.status).toBe("running");
    expect(calls.filter((call) => call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`))).toHaveLength(0);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    expect(calls.filter((call) => call.method === "POST" && call.url.includes("/dispatches"))).toHaveLength(1);
    const release = (await readRelease(database, done!.releaseId!))!;
    expect(release).toMatchObject({ kind: "rollback", sha: ROLLBACK_SHA, runId: "9876", state: "dispatched", restores: "rel-old" });
    expect(watchers).toEqual([{ kind: "release-watch", siteId: "site-h", releaseId: release.id, proposalId: "" }]);
  });

  it("reconciles an interrupted main move from the repository head without a second restore commit or move", async () => {
    const { database } = world([]);
    const target = (await readRelease(database, "rel-old"))!;
    let headSha = HEAD_SHA;
    let loseMoveResponse = true;
    let dispatchPosts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const call: Call = {
          method: init?.method ?? "GET",
          url: String(input),
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
        };
        calls.push(call);
        if (call.url.endsWith(`/repos/${REPO}/git/commits/${OLD_SHA}`)) return respond(200, { sha: OLD_SHA, tree: { sha: TARGET_TREE } });
        if (call.url.endsWith(`/repos/${REPO}/git/ref/heads/main`)) return respond(200, { object: { sha: headSha } });
        if (call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`)) return respond(201, { sha: ROLLBACK_SHA, tree: { sha: TARGET_TREE } });
        if (call.url.endsWith(`/repos/${REPO}/git/commits/${ROLLBACK_SHA}`)) return respond(200, { sha: ROLLBACK_SHA, tree: { sha: TARGET_TREE } });
        if (call.method === "PATCH" && call.url.endsWith(`/repos/${REPO}/git/refs/heads/main`)) {
          headSha = ROLLBACK_SHA;
          if (loseMoveResponse) throw new Error("network reset after move");
          return respond(200, { object: { sha: ROLLBACK_SHA } });
        }
        if (call.method === "POST" && call.url.startsWith(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/dispatches`)) {
          dispatchPosts += 1;
          return respond(200, { workflow_run_id: 9876, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/9876` });
        }
        throw new Error(`unexpected request: ${call.method} ${call.url}`);
      }),
    );

    const first = await rollbackRelease(database, site, target, "operator");
    expect(first.release).toBeNull();
    expect(first.error).toContain("moving the site's code could not be confirmed");
    expect(first.operationId).toBeTruthy();
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`))).toHaveLength(1);
    expect(dispatchPosts).toBe(0);

    calls = [];
    loseMoveResponse = false;
    const done = await runPublishOperation(database, first.operationId!, { enqueue: async () => undefined });
    expect(done?.status).toBe("running");
    expect(calls.filter((call) => call.method === "POST" && call.url.endsWith(`/repos/${REPO}/git/commits`))).toHaveLength(0);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    expect(calls.filter((call) => call.method === "GET" && call.url.endsWith(`/repos/${REPO}/git/ref/heads/main`))).toHaveLength(1);
    expect(dispatchPosts).toBe(1);
    const release = (await readRelease(database, done!.releaseId!))!;
    expect(release).toMatchObject({ kind: "rollback", sha: ROLLBACK_SHA, runId: "9876", state: "dispatched", restores: "rel-old" });
  });
});

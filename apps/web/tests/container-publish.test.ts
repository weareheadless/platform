import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));

import { preflightRelease, readRelease, rollbackTargetProblem, startRelease } from "@/lib/site-release";
import { rollbackRelease } from "@/lib/site-stage";
import { putTenantCredential } from "@/lib/tenant-credentials";
import { readProposal } from "@/lib/code-proposals";
import {
  isContainerPublishSite,
  isWixWorkspaceSite,
  readPublishGrant,
  readWorkerSiteConfig,
  workerConfigProblem,
} from "@/lib/publish-grants";
import { applyContainerPublishResult } from "@/lib/publish-result";
import { activePublishOperationForSite, createPublishOperation, latestPublishOperationForSite } from "@/lib/publish-operations";
import { createPending, readPending } from "@/lib/site-pending";
import { WIX_CLI_KIND, WIX_CLI_PROVIDER } from "@/lib/wix-cli-api-key";
import type { SiteRow } from "@/lib/sites";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const COMMIT = "3f786850e387550fdab836ed7e6dc881de23001b";
const TARGET_SHA = "4a897961f4986610ebc948fe8f7dd992ef34112c";
const NEW_COMMIT = "5c8d2f1a9b7e4d6f0a1b2c3d4e5f6a7b8c9d0e1f";
const REVISION = "rev-3bb2f8d53327c10b";
const USER_ID = "11111111-2222-4333-8444-555555555555";

type Call = { url: string; method: string; authorization: string | null; body: Record<string, unknown> | null };
let calls: Call[] = [];

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  name: "Fixture",
  url: "https://fixture.invalid",
  status: "ready",
  provider: "wix",
  external_ref: "wix-site-a",
  code_repo: "weareheadless/fixture-site",
  domain: null,
  domain_id: null,
  domain_status: null,
  release: null,
  brief: null,
  brief_used_at: null,
  design: null,
  direction: null,
  step: null,
  error: null,
  updated_at: "2026-12-01T00:00:00Z",
} as unknown as SiteRow;

type Fixture = {
  database: ReturnType<typeof testDatabase>["database"];
  sqlite: ReturnType<typeof testDatabase>["sqlite"];
  route?: (call: Call) => Response | undefined;
};

async function world(options: { appId?: boolean; cliSession?: boolean; proposal?: boolean } = {}): Promise<Fixture> {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, external_ref, code_repo, created_at, updated_at) VALUES ('site-a', 'tenant-a', 'Fixture', 'https://fixture.invalid', 'ready', 'wix', 'wix-site-a', 'weareheadless/fixture-site', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, workspace_id, base_url, token, token_sealed, conversation_id, created_at, updated_at) VALUES ('site-a', 'tenant-a', 'https://workspace.invalid/v1/workspace', NULL, ?, NULL, 'now', 'now')",
    )
    .run(await sealToken());
  sqlite
    .prepare(
      "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES ('site-a', 'wix', 'headless-client', 'sealed', 'client-a', 'active', '2026-12-01T00:00:00Z', ?)",
    )
    .run(JSON.stringify(options.appId === false ? {} : { appId: "app-tenant-a" }));
  if (options.cliSession !== false) {
    await putTenantCredential(database, {
      customerId: "tenant-a",
      provider: WIX_CLI_PROVIDER,
      kind: WIX_CLI_KIND,
      secret: { key: "wix-cli-api-key-fixture-0123456789", accountId: USER_ID },
    });
  }
  if (options.proposal !== false) {
    sqlite
      .prepare(
        `INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, preview_json, status, created_at,
           staged_branch, staged_revision, staged_sha, staged_tree, staged_at)
         VALUES ('proposal-1', 'site-a', 'tenant-a', 'Set the line wider', 'webmaster/wider', 'https://github.com/weareheadless/fixture-site/compare/main...webmaster/wider', 0,
           '[]', ?, 'proposed', '2026-12-17T10:00:00Z', 'webmaster/wider', ?, ?, 'tree-1', '2026-12-17T10:01:00Z')`,
      )
      .run(
        JSON.stringify({ revision: { identity: REVISION, state: "prepared", base_commit: TARGET_SHA, manifest: [] } }),
        REVISION,
        COMMIT,
      );
  }
  return { database, sqlite };
}

async function sealToken(): Promise<string> {
  const { sealSecretValue } = await import("@/lib/sealed-secrets");
  return sealSecretValue("tenant-workspace-bearer-token");
}

/**
 * The commit read a press makes before it hands anything to a container: the staged commit's own
 * tree is what the row says the owner looked at. A test that wants a different answer installs
 * `fixture.route`; the default is the truth of the fixture above.
 */
function stagedCommitRead(call: Call): Response | undefined {
  if (call.method !== "GET") return undefined;
  if (call.url === `https://api.github.com/repos/weareheadless/fixture-site/git/ref/heads/${encodeURIComponent("webmaster/wider")}`) {
    return json({ object: { sha: COMMIT } });
  }
  const match = /^https:\/\/api\.github\.com\/repos\/weareheadless\/fixture-site\/git\/commits\/([0-9a-f]{40})$/.exec(call.url);
  if (!match) return undefined;
  return json({ sha: match[1], tree: { sha: "tree-1" } });
}

function stubFetch(fixture: Fixture, answer: (call: Call) => Response | undefined): void {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        authorization: init?.headers ? new Headers(init.headers).get("authorization") : null,
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      };
      calls.push(call);
      const response = fixture.route?.(call) ?? answer(call) ?? stagedCommitRead(call);
      if (!response) throw new Error(`unexpected request: ${call.method} ${call.url}`);
      return response;
    }),
  );
}

/** The calls that reach the tenant container, which is where a press writes. */
function workspaceCalls(): Call[] {
  return calls.filter((call) => !call.url.startsWith("https://api.github.com"));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function accepted(call: Call, options: { dryRun?: boolean; commit?: string; state?: string } = {}): Response | undefined {
  if (call.url !== "https://workspace.invalid/v1/workspace/publish") return undefined;
  const body = call.body as { grant: { id: string; commit: string; dryRun: boolean } };
  return json(
    {
      accepted: true,
      state: "running",
      grantId: body.grant.id,
      commit: options.commit ?? body.grant.commit,
      dryRun: options.dryRun ?? body.grant.dryRun,
    },
    202,
  );
}

beforeEach(() => {
  env.clear();
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  env.set("GITHUB_CODE_TOKEN", "github-code-token-fixture");
  calls = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("publishing a Wix workspace change in the tenant container (async)", () => {
  it("issues a single-use grant, gets 202, and records the reported commit, time, result and URL", async () => {
    const fixture = await world();
    stubFetch(fixture, (call) => accepted(call));
    const before = Date.now();
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { release, error } = await startRelease(fixture.database, site, proposal, "owner");

    expect(error).toBeNull();
    expect(release).toMatchObject({
      state: "running",
      sha: COMMIT,
      publishedUrl: null,
      kind: "release",
      finishedAt: null,
    });
    expect(release?.finishedAt).toBeNull();

    expect(workspaceCalls()).toHaveLength(1);
    const call = workspaceCalls()[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://workspace.invalid/v1/workspace/publish");
    expect(call.authorization).toBe("Bearer tenant-workspace-bearer-token");
    const body = call.body as {
      grant: { id: string; tenant: string; commit: string; expiresAt: string; dryRun: boolean };
      repository: string;
      siteId: string;
    };
    expect(body.repository).toBe("weareheadless/fixture-site");
    expect(body.siteId).toBe("site-a");
    expect(body.grant.tenant).toBe("tenant-a");
    expect(body.grant.commit).toBe(COMMIT);
    expect(body.grant.dryRun).toBe(false);
    expect(body.grant.id).toMatch(/[0-9a-f-]{36}/);
    const expiresMs = Date.parse(body.grant.expiresAt);
    expect(expiresMs - before).toBeLessThanOrEqual(10 * 60_000 + 50);
    expect(expiresMs - before).toBeGreaterThan(9 * 60_000);

    const runningGrant = await readPublishGrant(fixture.database, body.grant.id);
    expect(runningGrant).toMatchObject({
      status: "issued",
      commit: COMMIT,
      tenant: "tenant-a",
      siteId: "site-a",
      releaseId: release!.id,
      dryRun: false,
    });
    const runningRow = fixture.sqlite.prepare("SELECT state, finished_at FROM site_releases WHERE id = ?").get(release!.id) as {
      state: string;
      finished_at: string | null;
    };
    expect(runningRow).toEqual({ state: "running", finished_at: null });

    // The DO reports the outcome later to the dashboard internal route.
    const applied = await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: body.grant.id,
      state: "succeeded",
      commit: COMMIT,
      url: "https://www.fixture.test/",
      dryRun: false,
      pushed: true,
    });
    expect(applied.ok).toBe(true);
    const grant = await readPublishGrant(fixture.database, body.grant.id);
    expect(grant).toMatchObject({
      status: "succeeded",
      commit: COMMIT,
      resultUrl: "https://www.fixture.test/",
      resultCommit: COMMIT,
      dryRun: false,
    });
    expect(grant?.finishedAt).toBeTruthy();
    expect(grant?.consumedAt).toBeTruthy();
    const storedRelease = await readRelease(fixture.database, release!.id);
    expect(storedRelease).toMatchObject({
      state: "succeeded",
      publishedUrl: "https://www.fixture.test/",
    });
    expect(storedRelease?.finishedAt).toBeTruthy();
    const row = fixture.sqlite.prepare("SELECT published_url, finished_at FROM site_releases WHERE id = ?").get(release!.id) as {
      published_url: string;
      finished_at: string;
    };
    expect(row.published_url).toBe("https://www.fixture.test/");
    expect(row.finished_at).toBeTruthy();
    expect((await readProposal(fixture.database, "proposal-1"))?.status).toBe("released");
  });

  it("dryRun sends a dry-run grant and records {previewId, previewUrl} from the reported result", async () => {
    const fixture = await world();
    stubFetch(fixture, (call) => accepted(call, { dryRun: true }));
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { release, error } = await startRelease(fixture.database, site, proposal, "owner", null, undefined, { dryRun: true });
    expect(error).toBeNull();
    expect(release?.state).toBe("running");
    expect(release?.publishedUrl).toBeNull();
    const grantBody = calls.find((call) => call.url.endsWith("/publish"))!.body as { grant: { id: string; dryRun: boolean } };
    expect(grantBody.grant.dryRun).toBe(true);
    expect((await readPublishGrant(fixture.database, grantBody.grant.id))?.dryRun).toBe(true);

    await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: grantBody.grant.id,
      state: "succeeded",
      commit: COMMIT,
      dryRun: true,
      previewId: "pv-1",
      previewUrl: "https://preview.example.test/pv-1",
    });
    const grant = await readPublishGrant(fixture.database, grantBody.grant.id);
    expect(grant).toMatchObject({ status: "succeeded", dryRun: true, previewId: "pv-1", previewUrl: "https://preview.example.test/pv-1", resultUrl: null });
    const stored = await readRelease(fixture.database, release!.id);
    expect(stored).toMatchObject({
      state: "succeeded",
      previewId: "pv-1",
      previewUrl: "https://preview.example.test/pv-1",
      publishedUrl: null,
    });
  });

  it("records a refused container publish as a failed release and grant immediately, with no URL", async () => {
    const fixture = await world();
    stubFetch(fixture, (call) => {
      if (call.url.endsWith("/publish")) {
        return json({ error: "publish_failed", detail: "something failed" }, 502);
      }
      return undefined;
    });
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { release, error } = await startRelease(fixture.database, site, proposal, "owner");
    expect(error).toContain("refused");
    expect(release?.state).toBe("failed");
    expect(release?.publishedUrl ?? null).toBeNull();
    expect(release?.detail).toContain("refused");
    const grantRow = fixture.sqlite.prepare("SELECT id FROM publish_grants LIMIT 1").get() as { id: string };
    const grant = await readPublishGrant(fixture.database, grantRow.id);
    expect(grant?.status).toBe("failed");
    expect(grant?.resultDetail).toContain("refused");
  });

  it("refuses a container publish that acknowledges a different commit", async () => {
    const fixture = await world();
    stubFetch(fixture, (call) => accepted(call, { commit: TARGET_SHA }));
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { release, error } = await startRelease(fixture.database, site, proposal, "owner");
    expect(error).toContain("different commit");
    expect(release?.state).toBe("failed");
    const grantRow = fixture.sqlite.prepare("SELECT id FROM publish_grants LIMIT 1").get() as { id: string };
    expect((await readPublishGrant(fixture.database, grantRow.id))?.status).toBe("failed");
  });

  it("refuses a container press whose commit is not the staged tree, and grants nothing", async () => {
    const fixture = await world();
    fixture.route = (call) =>
      call.url.endsWith(`/git/commits/${COMMIT}`) ? json({ sha: COMMIT, tree: { sha: "tree-somebody-else" } }) : undefined;
    stubFetch(fixture, () => undefined);
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { release, error } = await startRelease(fixture.database, site, proposal, "owner");
    expect(release).toBeNull();
    expect(error).toContain("not the one you were shown");
    expect(calls.some((call) => call.url.endsWith("/publish"))).toBe(false);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM publish_grants").get()).toEqual({ n: 0 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get()).toEqual({ n: 0 });
  });

  it("refuses a container publish when the tenant's Wix app id is not configured", async () => {
    const fixture = await world({ appId: false });
    stubFetch(fixture, () => undefined);
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { preflightRelease } = await import("@/lib/site-release");
    const preflight = await preflightRelease(fixture.database, site, proposal);
    expect(preflight.error).toMatch(/app id/i);
    expect(preflight.release).toBeNull();
  });

  it("only selects the container path when the tenant has the Wix CLI session", async () => {
    const legacy = await world({ cliSession: false });
    expect(await isWixWorkspaceSite(legacy.database, site)).toBe(false);
    const configured = await world();
    expect(await isWixWorkspaceSite(configured.database, site)).toBe(true);
  });
});

describe("publishing a platform workspace site in the tenant container (artifact upload)", () => {
  const platformSite = {
    ...site,
    provider: "emdash",
    hosting: "platform",
    external_ref: null,
  } as SiteRow;

  it("uses the container grant path with no Wix credential, connection or app id", async () => {
    const fixture = await world({ cliSession: false });
    fixture.sqlite
      .prepare("UPDATE sites SET provider = 'emdash', hosting = 'platform', external_ref = NULL WHERE id = 'site-a'")
      .run();
    fixture.sqlite.prepare("DELETE FROM site_connections WHERE site_id = 'site-a'").run();
    fixture.sqlite.prepare("DELETE FROM tenant_credentials WHERE customer_id = 'tenant-a'").run();
    stubFetch(fixture, (call) => accepted(call));

    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const preflight = await preflightRelease(fixture.database, platformSite, proposal);
    expect(preflight).toEqual({ release: null, error: null });

    const { release, error } = await startRelease(fixture.database, platformSite, proposal, "owner");
    expect(error).toBeNull();
    expect(release).toMatchObject({
      state: "running",
      repo: "weareheadless/fixture-site",
      sha: COMMIT,
      runId: null,
    });
    const publishCall = calls.find((call) => call.url.endsWith("/publish"))!;
    expect(publishCall.authorization).toBe("Bearer tenant-workspace-bearer-token");
    expect(publishCall.body).toMatchObject({
      repository: "weareheadless/fixture-site",
      siteId: "site-a",
      grant: { tenant: "tenant-a", commit: COMMIT, dryRun: false },
    });
    expect(calls.some((call) => call.url.includes("api.wix.com") || call.url.includes("/actions/"))).toBe(false);
  });

  it("accepts a platform container release as a rollback target, unlike a legacy site-workflow release", async () => {
    const fixture = await world({ cliSession: false });
    fixture.sqlite
      .prepare("UPDATE sites SET provider = 'emdash', hosting = 'platform', external_ref = NULL WHERE id = 'site-a'")
      .run();
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('rel-container', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release', 'container')",
      )
      .run(TARGET_SHA);
    const target = (await readRelease(fixture.database, "rel-container"))!;
    expect(target.source).toBe("container");
    expect(rollbackTargetProblem(platformSite, target)).toBeNull();
    expect(
      rollbackTargetProblem(platformSite, {
        ...target,
        source: "legacy",
      }),
    ).toMatch(/not built in the site's container/);
    expect(
      rollbackTargetProblem(platformSite, {
        ...target,
        repo: "weareheadless/another-site",
      }),
    ).toMatch(/different repository/);
  });

  it("refuses a platform site with no workspace before any write or dispatch", async () => {
    const fixture = await world({ cliSession: false });
    fixture.sqlite
      .prepare("UPDATE sites SET provider = 'emdash', hosting = 'platform', external_ref = NULL WHERE id = 'site-a'")
      .run();
    fixture.sqlite.prepare("DELETE FROM site_agents WHERE site_id = 'site-a'").run();
    stubFetch(fixture, () => undefined);
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const preflight = await preflightRelease(fixture.database, platformSite, proposal);
    expect(preflight).toMatchObject({ release: null });
    expect(preflight.error).toMatch(/no workspace is connected/i)
    const started = await startRelease(fixture.database, platformSite, proposal, "owner");
    expect(started.release).toBeNull();
    expect(started.error).toMatch(/no workspace is connected/i)
    expect(calls).toEqual([]);
  });
});

describe("publishing a worker-hosted site in the tenant container (wrangler deploy)", () => {
  const workerSite = {
    ...site,
    provider: "emdash",
    hosting: "worker",
    external_ref: null,
  } as SiteRow;
  const workerConfig = {
    workerScript: "alaguillotine",
    cloudflareAccountId: "804e0000000000000000000000000000",
    d1DatabaseId: "830aa6e6-d1bb-4cfa-98cf-b7c8e5284755",
  };

  async function workerWorld(config: Record<string, unknown> | null = workerConfig): Promise<Fixture> {
    const fixture = await world({ cliSession: false });
    fixture.sqlite
      .prepare("UPDATE sites SET provider = 'emdash', hosting = 'worker', external_ref = NULL WHERE id = 'site-a'")
      .run();
    fixture.sqlite.prepare("DELETE FROM tenant_credentials WHERE customer_id = 'tenant-a'").run();
    fixture.sqlite
      .prepare(
        "UPDATE site_connections SET provider = 'emdash', credential = 'worker-config', secret_sealed = '', site_ref = 'worker-config', config_json = ? WHERE site_id = 'site-a'",
      )
      .run(JSON.stringify(config ?? {}));
    return fixture;
  }

  it("selects the container path, reads the non-secret worker config, and sends the grant to the workspace", async () => {
    const fixture = await workerWorld();
    expect(await isContainerPublishSite(fixture.database, workerSite)).toBe(true);
    expect(await readWorkerSiteConfig(fixture.database, "site-a")).toEqual(workerConfig);
    expect(workerConfigProblem(workerConfig)).toBeNull();

    stubFetch(fixture, (call) => accepted(call));
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    expect(await preflightRelease(fixture.database, workerSite, proposal)).toEqual({ release: null, error: null });

    const { release, error } = await startRelease(fixture.database, workerSite, proposal, "owner");
    expect(error).toBeNull();
    expect(release).toMatchObject({
      state: "running",
      repo: "weareheadless/fixture-site",
      sha: COMMIT,
      runId: null,
      source: "container",
    });
    const publishCall = calls.find((call) => call.url.endsWith("/publish"))!;
    expect(publishCall.authorization).toBe("Bearer tenant-workspace-bearer-token");
    expect(publishCall.body).toMatchObject({
      repository: "weareheadless/fixture-site",
      siteId: "site-a",
      grant: { tenant: "tenant-a", commit: COMMIT, dryRun: false },
    });
    expect(calls.some((call) => /api\.wix\.com|\/actions\//.test(call.url))).toBe(false);

    const body = publishCall.body as { grant: { id: string } };
    await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: body.grant.id,
      state: "succeeded",
      commit: COMMIT,
      url: "https://alaguillotine.weareheadless.workers.dev",
      dryRun: false,
      pushed: true,
    });
    const grant = await readPublishGrant(fixture.database, body.grant.id);
    expect(grant).toMatchObject({ status: "succeeded", resultUrl: "https://alaguillotine.weareheadless.workers.dev" });
    expect((await readRelease(fixture.database, release!.id))?.publishedUrl).toBe(
      "https://alaguillotine.weareheadless.workers.dev",
    );
  });

  it("refuses a worker site with no workspace before any write", async () => {
    const fixture = await workerWorld();
    fixture.sqlite.prepare("DELETE FROM site_agents WHERE site_id = 'site-a'").run();
    stubFetch(fixture, () => undefined);
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    expect(await isContainerPublishSite(fixture.database, workerSite)).toBe(false);
    const preflight = await preflightRelease(fixture.database, workerSite, proposal);
    expect(preflight.error).toMatch(/no workspace is connected/i);
    const started = await startRelease(fixture.database, workerSite, proposal, "owner");
    expect(started.release).toBeNull();
    expect(started.error).toMatch(/no workspace is connected/i);
    expect(calls).toEqual([]);
  });

  it("refuses a worker site whose script or account id is missing or malformed before any merge", async () => {
    for (const [config, pattern] of [
      [{ cloudflareAccountId: workerConfig.cloudflareAccountId }, /worker script name/i],
      [{ workerScript: "alaguillotine" }, /cloudflare account id/i],
      [{ workerScript: "alaguillotine", cloudflareAccountId: "not-hex", d1DatabaseId: workerConfig.d1DatabaseId }, /cloudflare account id/i],
      [{ workerScript: "alaguillotine", cloudflareAccountId: workerConfig.cloudflareAccountId, d1DatabaseId: "nope" }, /D1 database id/i],
    ] as Array<[Record<string, unknown>, RegExp]>) {
      const fixture = await workerWorld(config);
      stubFetch(fixture, () => undefined);
      const proposal = (await readProposal(fixture.database, "proposal-1"))!;
      const preflight = await preflightRelease(fixture.database, workerSite, proposal);
      expect(preflight.error).toMatch(pattern);
      const started = await startRelease(fixture.database, workerSite, proposal, "owner");
      expect(started.release).toBeNull();
      expect(started.error).toMatch(pattern);
      expect(calls).toEqual([]);
    }
  });

  it("accepts a worker container release as a rollback target and refuses rollback without worker config", async () => {
    const fixture = await workerWorld();
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('rel-worker', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release', 'container')",
      )
      .run(TARGET_SHA);
    const target = (await readRelease(fixture.database, "rel-worker"))!;
    expect(rollbackTargetProblem(workerSite, target)).toBeNull();

    const broken = await workerWorld({});
    stubFetch(broken, () => undefined);
    const targetBroken = (await readRelease(broken.database, (await (async () => {
      broken.sqlite
        .prepare(
          "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('rel-worker', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release', 'container')",
        )
        .run(TARGET_SHA);
      return "rel-worker";
    })())))!;
    const rolled = await rollbackRelease(broken.database, workerSite, targetBroken, "owner");
    expect(rolled.error).toMatch(/Worker script name/i);
    expect(calls).toEqual([]);
  });

  it("rolls back a worker site in the container and completes the operation only on the reported live result", async () => {
    const fixture = await workerWorld();
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('rel-worker-live', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release', 'container')",
      )
      .run(TARGET_SHA);
    stubFetch(fixture, (call) => {
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${TARGET_SHA}`)) {
        return json({ sha: TARGET_SHA, tree: { sha: "tree-old" } });
      }
      if (call.method === "GET" && call.url.endsWith("/git/ref/heads/main")) {
        return json({ object: { sha: "main-head-before-rollback" } });
      }
      if (call.method === "POST" && call.url.endsWith("/git/commits")) {
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } }, 201);
      }
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${NEW_COMMIT}`)) {
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } });
      }
      return accepted(call);
    });
    const target = (await readRelease(fixture.database, "rel-worker-live"))!;
    const { release, error } = await rollbackRelease(fixture.database, workerSite, target, "owner");
    expect(error).toBeNull();
    expect(release).toMatchObject({ kind: "rollback", restores: "rel-worker-live", sha: NEW_COMMIT, state: "running" });
    const publishCall = calls.find((call) => call.url.endsWith("/publish"))!;
    const body = publishCall.body as { grant: { id: string; commit: string }; siteId: string };
    expect(body.grant.commit).toBe(NEW_COMMIT);
    expect(body.siteId).toBe("site-a");
    expect(await activePublishOperationForSite(fixture.database, "site-a")).toMatchObject({
      kind: "rollback",
      status: "running",
      releaseId: release!.id,
    });
    expect((await latestPublishOperationForSite(fixture.database, "site-a"))?.status).toBe("running");
    await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: body.grant.id,
      state: "succeeded",
      commit: NEW_COMMIT,
      url: "https://alaguillotine.weareheadless.workers.dev",
      pushed: true,
    });
    expect((await latestPublishOperationForSite(fixture.database, "site-a"))?.status).toBe("succeeded");
    expect((await readRelease(fixture.database, release!.id))?.state).toBe("succeeded");
  });
});

describe("rolling back a Wix workspace site in the container (linear history)", () => {
  it("creates a new commit on main with the earlier tree, grants that commit, and records the result", async () => {
    const fixture = await world({ proposal: false });
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind) VALUES ('rel-live', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release')",
      )
      .run(TARGET_SHA);
    stubFetch(fixture, (call) => {
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${TARGET_SHA}`)) {
        return json({ sha: TARGET_SHA, tree: { sha: "tree-old" } });
      }
      if (call.method === "GET" && call.url.endsWith("/git/ref/heads/main")) {
        return json({ object: { sha: "main-head-before-rollback" } });
      }
      if (call.method === "POST" && call.url.endsWith("/git/commits")) {
        expect(call.body).toEqual({
          message: "Roll back to 4a89796",
          tree: "tree-old",
          parents: ["main-head-before-rollback"],
        });
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } }, 201);
      }
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${NEW_COMMIT}`)) {
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } });
      }
      return accepted(call);
    });
    const target = (await readRelease(fixture.database, "rel-live"))!;
    const { release, error } = await rollbackRelease(fixture.database, site, target, "owner");
    expect(error).toBeNull();
    expect(release).toMatchObject({
      kind: "rollback",
      restores: "rel-live",
      sha: NEW_COMMIT,
      state: "running",
      finishedAt: null,
    });
    const publishCall = calls.find((call) => call.url.endsWith("/publish"))!;
    const body = publishCall.body as { grant: { tenant: string; commit: string; id: string } };
    expect(body.grant.tenant).toBe("tenant-a");
    expect(body.grant.commit).toBe(NEW_COMMIT);
    const grant = await readPublishGrant(fixture.database, body.grant.id);
    expect(grant).toMatchObject({ commit: NEW_COMMIT, releaseId: release!.id, status: "issued" });

    await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: body.grant.id,
      state: "succeeded",
      commit: NEW_COMMIT,
      url: "https://www.fixture.test/older",
    });
    const finalGrant = await readPublishGrant(fixture.database, body.grant.id);
    expect(finalGrant).toMatchObject({ commit: NEW_COMMIT, status: "succeeded" });
    const stored = fixture.sqlite.prepare("SELECT kind, restores, state, published_url, sha, source FROM site_releases WHERE id = ?").get(release!.id) as {
      kind: string;
      restores: string;
      state: string;
      published_url: string;
      sha: string;
      source: string;
    };
    expect(stored).toEqual({
      kind: "rollback",
      restores: "rel-live",
      state: "succeeded",
      published_url: "https://www.fixture.test/older",
      sha: NEW_COMMIT,
      source: "container",
    });
  });
});

describe("rolling back a platform workspace site in the container (linear history)", () => {
  it("creates and verifies a linear rollback commit on main, grants it, and lists the rollback in site history", async () => {
    const fixture = await world({ proposal: false, cliSession: false });
    fixture.sqlite
      .prepare("UPDATE sites SET provider = 'emdash', hosting = 'platform', external_ref = NULL WHERE id = 'site-a'")
      .run();
    fixture.sqlite.prepare("DELETE FROM site_connections WHERE site_id = 'site-a'").run();
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('rel-live', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release', 'container')",
      )
      .run(TARGET_SHA);
    stubFetch(fixture, (call) => {
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${TARGET_SHA}`)) {
        return json({ sha: TARGET_SHA, tree: { sha: "tree-old" } });
      }
      if (call.method === "GET" && call.url.endsWith("/git/ref/heads/main")) {
        return json({ object: { sha: "main-head-before-rollback" } });
      }
      if (call.method === "POST" && call.url.endsWith("/git/commits")) {
        expect(call.body).toEqual({
          message: "Roll back to 4a89796",
          tree: "tree-old",
          parents: ["main-head-before-rollback"],
        });
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } }, 201);
      }
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${NEW_COMMIT}`)) {
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } });
      }
      return accepted(call);
    });
    const platformSite = {
      ...site,
      provider: "emdash",
      hosting: "platform",
      external_ref: null,
    } as SiteRow;
    const target = (await readRelease(fixture.database, "rel-live"))!;
    const { release, error } = await rollbackRelease(fixture.database, platformSite, target, "owner");
    expect(error).toBeNull();
    expect(release).toMatchObject({
      kind: "rollback",
      restores: "rel-live",
      repo: "weareheadless/fixture-site",
      sha: NEW_COMMIT,
      state: "running",
      source: "container",
    });
    expect(calls.some((call) => call.url.includes("/actions/"))).toBe(false);
    const publishCall = calls.find((call) => call.url.endsWith("/publish"))!;
    const body = publishCall.body as { grant: { tenant: string; commit: string; id: string }; repository: string; siteId: string };
    expect(body).toMatchObject({
      repository: "weareheadless/fixture-site",
      siteId: "site-a",
      grant: { tenant: "tenant-a", commit: NEW_COMMIT },
    });
    const grant = await readPublishGrant(fixture.database, body.grant.id);
    expect(grant).toMatchObject({ commit: NEW_COMMIT, releaseId: release!.id, status: "issued" });
    // Only a verified live result completes the operation: dispatch alone leaves it running.
    expect(await activePublishOperationForSite(fixture.database, "site-a")).toMatchObject({
      kind: "rollback",
      status: "running",
      releaseId: release!.id,
    });
    expect((await latestPublishOperationForSite(fixture.database, "site-a"))?.status).toBe("running");

    await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: body.grant.id,
      state: "succeeded",
      commit: NEW_COMMIT,
      url: "https://fixture.invalid/older",
      pushed: true,
    });
    expect((await latestPublishOperationForSite(fixture.database, "site-a"))?.status).toBe("succeeded");
    const stored = fixture.sqlite
      .prepare("SELECT kind, restores, state, published_url, sha, source FROM site_releases WHERE id = ?")
      .get(release!.id) as { kind: string; restores: string; state: string; published_url: string; sha: string; source: string };
    expect(stored).toEqual({
      kind: "rollback",
      restores: "rel-live",
      state: "succeeded",
      published_url: "https://fixture.invalid/older",
      sha: NEW_COMMIT,
      source: "container",
    });
    const { readHistory } = await import("@/lib/site-history");
    const entries = await readHistory(fixture.database, "site-a");
    const listed = entries.find((entry) => entry.kind === "release" && entry.id === release!.id);
    expect(listed).toMatchObject({ kind: "release", releaseKind: "rollback", status: "rollback", restores: "rel-live" });
  });

  it("refuses to grant a rollback commit whose verified tree differs from the release being restored", async () => {
    const fixture = await world({ proposal: false, cliSession: false });
    fixture.sqlite
      .prepare("UPDATE sites SET provider = 'emdash', hosting = 'platform', external_ref = NULL WHERE id = 'site-a'")
      .run();
    fixture.sqlite.prepare("DELETE FROM site_connections WHERE site_id = 'site-a'").run();
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('rel-live', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release', 'container')",
      )
      .run(TARGET_SHA);
    stubFetch(fixture, (call) => {
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${TARGET_SHA}`)) {
        return json({ sha: TARGET_SHA, tree: { sha: "tree-old" } });
      }
      if (call.method === "GET" && call.url.endsWith("/git/ref/heads/main")) {
        return json({ object: { sha: "main-head-before-rollback" } });
      }
      if (call.method === "POST" && call.url.endsWith("/git/commits")) {
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } }, 201);
      }
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${NEW_COMMIT}`)) {
        return json({ sha: NEW_COMMIT, tree: { sha: "some-other-tree" } });
      }
      return accepted(call);
    });
    const platformSite = { ...site, provider: "emdash", hosting: "platform", external_ref: null } as SiteRow;
    const target = (await readRelease(fixture.database, "rel-live"))!;
    const { release, error } = await rollbackRelease(fixture.database, platformSite, target, "owner");
    expect(release).toBeNull();
    expect(error).toMatch(/exact tree/);
    expect(calls.some((call) => call.url.endsWith("/publish"))).toBe(false);
    expect(calls.some((call) => call.url.includes("/actions/"))).toBe(false);
    const rows = fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM publish_grants").get() as { n: number };
    expect(rows.n).toBe(0);
  });
});


describe("rollback recovery and boundaries in the container", () => {
  async function rollbackWorld(options: { hosting?: "wix" | "platform" | "worker"; proposal?: boolean } = {}) {
    const hosting = options.hosting ?? "wix";
    const fixture = await world({ proposal: options.proposal ?? false, cliSession: hosting === "wix" });
    if (hosting !== "wix") {
      fixture.sqlite
        .prepare("UPDATE sites SET provider = 'emdash', hosting = ?, external_ref = NULL WHERE id = 'site-a'")
        .run(hosting);
      fixture.sqlite.prepare("DELETE FROM site_connections WHERE site_id = 'site-a'").run();
      fixture.sqlite.prepare("DELETE FROM tenant_credentials WHERE customer_id = 'tenant-a'").run();
      if (hosting === "worker") {
        fixture.sqlite
          .prepare(
            "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES ('site-a', 'emdash', 'worker-config', '', 'worker-config', 'active', '2026-12-01T00:00:00Z', ?)",
          )
          .run(
            JSON.stringify({
              workerScript: "alaguillotine",
              cloudflareAccountId: "804e0000000000000000000000000000",
              d1DatabaseId: "830aa6e6-d1bb-4cfa-98cf-b7c8e5284755",
            }),
          );
      }
    }
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('rel-live', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release', 'container')",
      )
      .run(TARGET_SHA);
    return fixture;
  }

  function rollbackServer(fixture: Fixture) {
    let commits = 0;
    let publishes = 0;
    stubFetch(fixture, (call) => {
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${TARGET_SHA}`)) {
        return json({ sha: TARGET_SHA, tree: { sha: "tree-old" } });
      }
      if (call.method === "GET" && call.url.endsWith("/git/ref/heads/main")) {
        return json({ object: { sha: "main-head-before-rollback" } });
      }
      if (call.method === "POST" && call.url.endsWith("/git/commits")) {
        commits += 1;
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } }, 201);
      }
      if (call.method === "GET" && call.url.endsWith(`/git/commits/${NEW_COMMIT}`)) {
        return json({ sha: NEW_COMMIT, tree: { sha: "tree-old" } });
      }
      if (call.url.endsWith("/publish")) {
        publishes += 1;
        return accepted(call);
      }
      return undefined;
    });
    return {
      get commits() {
        return commits;
      },
      get publishes() {
        return publishes;
      },
    };
  }

  const count = (fixture: Fixture, table: string): number =>
    (fixture.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  const grantIdOf = (): string =>
    (calls.find((call) => call.url.endsWith("/publish"))!.body as { grant: { id: string } }).grant.id;

  it("keeps the rollback running and resumes the same restore and release on repeated presses", async () => {
    const fixture = await rollbackWorld();
    const server = rollbackServer(fixture);
    const target = (await readRelease(fixture.database, "rel-live"))!;

    const first = await rollbackRelease(fixture.database, site, target, "owner");
    expect(first.error).toBeNull();
    expect(first.release).toMatchObject({ kind: "rollback", sha: NEW_COMMIT, state: "running" });
    expect(server.commits).toBe(1);
    expect(server.publishes).toBe(1);
    const active = await activePublishOperationForSite(fixture.database, "site-a");
    expect(active).toMatchObject({
      kind: "rollback",
      rollbackTargetId: "rel-live",
      status: "running",
      releaseId: first.release!.id,
    });
    expect((await latestPublishOperationForSite(fixture.database, "site-a"))?.status).toBe("running");

    // A second press while the result is unknown reuses the active operation and release.
    const second = await rollbackRelease(fixture.database, site, target, "owner");
    expect(second.error).toBeNull();
    expect(second.release?.id).toBe(first.release!.id);
    expect(server.commits).toBe(1);
    expect(server.publishes).toBe(1);

    // Even after the runner lease expires, resuming reads the journaled release and never restores or publishes again.
    fixture.sqlite
      .prepare("UPDATE publish_operations SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
      .run(active!.id);
    const third = await rollbackRelease(fixture.database, site, target, "owner");
    expect(third.error).toBeNull();
    expect(third.release?.id).toBe(first.release!.id);
    expect(server.commits).toBe(1);
    expect(server.publishes).toBe(1);
    expect((await readRelease(fixture.database, first.release!.id))?.state).toBe("running");

    await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: grantIdOf(),
      state: "succeeded",
      commit: NEW_COMMIT,
      url: "https://www.fixture.test/older",
      pushed: true,
    });
    expect((await latestPublishOperationForSite(fixture.database, "site-a"))?.status).toBe("succeeded");
    expect((await readRelease(fixture.database, first.release!.id))?.state).toBe("succeeded");
    expect(server.commits).toBe(1);
    expect(server.publishes).toBe(1);
  });

  it("reports source restored, not live when the rollback fails after the commit was pushed", async () => {
    const fixture = await rollbackWorld();
    const server = rollbackServer(fixture);
    const target = (await readRelease(fixture.database, "rel-live"))!;
    const first = await rollbackRelease(fixture.database, site, target, "owner");
    expect(first.error).toBeNull();

    await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: grantIdOf(),
      state: "failed",
      commit: NEW_COMMIT,
      pushed: true,
      detail: "wix release failed (exit 1): boom",
    });

    const release = await readRelease(fixture.database, first.release!.id);
    expect(release?.state).toBe("failed");
    expect(release?.detail).toContain("source restored, not live");
    expect((await readPublishGrant(fixture.database, grantIdOf()))?.resultDetail).toContain("source restored, not live");
    const operation = await latestPublishOperationForSite(fixture.database, "site-a");
    expect(operation?.status).toBe("failed");
    expect(operation?.error).toContain("source restored, not live");
    expect(await activePublishOperationForSite(fixture.database, "site-a")).toBeNull();

    const { runSiteJob } = await import("@/lib/site-jobs");
    await runSiteJob(
      { kind: "release-watch", siteId: "site-a", releaseId: release!.id, proposalId: "" },
      { inline: true, database: fixture.database },
    );
    const message = fixture.sqlite
      .prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1")
      .get() as { body: string };
    expect(message.body).toContain("source restored, not live");
    expect(message.body).not.toContain("site is unchanged");
    expect(server.commits).toBe(1);
    expect(server.publishes).toBe(1);
  });

  it("refuses a competing publish while a rollback result is unknown and leaves no trace", async () => {
    const fixture = await rollbackWorld({ proposal: true });
    rollbackServer(fixture);
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('rel-other', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-16T15:00:00Z', '2026-12-16T15:04:00Z', 'release', 'container')",
      )
      .run(COMMIT);
    const target = (await readRelease(fixture.database, "rel-live"))!;
    const first = await rollbackRelease(fixture.database, site, target, "owner");
    expect(first.error).toBeNull();
    const before = {
      operations: count(fixture, "publish_operations"),
      grants: count(fixture, "publish_grants"),
      releases: count(fixture, "site_releases"),
      calls: calls.length,
    };

    const blockedProposal = await createPublishOperation(fixture.database, site, {
      proposalId: "proposal-1",
      requestedBy: "owner",
    });
    expect(blockedProposal.operation).toBeNull();
    expect(blockedProposal.error).toMatch(/rollback is already running/i);
    const blockedContent = await createPublishOperation(fixture.database, site, {
      changeId: "change-1",
      requestedBy: "owner",
    });
    expect(blockedContent.operation).toBeNull();
    expect(blockedContent.error).toMatch(/rollback is already running/i);

    const other = (await readRelease(fixture.database, "rel-other"))!;
    const competing = await rollbackRelease(fixture.database, site, other, "owner");
    expect(competing.release).toBeNull();
    expect(competing.error).toMatch(/rollback is already running/i);

    expect(count(fixture, "publish_operations")).toBe(before.operations);
    expect(count(fixture, "publish_grants")).toBe(before.grants);
    expect(count(fixture, "site_releases")).toBe(before.releases);
    expect(calls.length).toBe(before.calls);
  });

  it("leaves CMS content untouched across a rollback and its result", async () => {
    const fixture = await rollbackWorld();
    const server = rollbackServer(fixture);
    const pending = await createPending(
      fixture.database,
      site,
      "Change the words.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    const before = await readPending(fixture.database, pending.id);
    const target = (await readRelease(fixture.database, "rel-live"))!;
    const first = await rollbackRelease(fixture.database, site, target, "owner");
    expect(first.error).toBeNull();
    await applyContainerPublishResult(fixture.database, "tenant-a", {
      grantId: grantIdOf(),
      state: "succeeded",
      commit: NEW_COMMIT,
      url: "https://www.fixture.test/older",
      pushed: true,
    });
    expect(await readPending(fixture.database, pending.id)).toEqual(before);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM site_publishes").get()).toMatchObject({ n: 0 });
    expect(server.commits).toBe(1);
    expect(server.publishes).toBe(1);
    expect(
      calls.every(
        (call) => call.url.startsWith("https://api.github.com/") || call.url === "https://workspace.invalid/v1/workspace/publish",
      ),
    ).toBe(true);
  });
});

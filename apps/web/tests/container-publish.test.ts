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

import { readRelease, startRelease } from "@/lib/site-release";
import { rollbackRelease } from "@/lib/site-stage";
import { putTenantCredential } from "@/lib/tenant-credentials";
import { readProposal } from "@/lib/code-proposals";
import { isWixWorkspaceSite, readPublishGrant } from "@/lib/publish-grants";
import { WIX_CLI_KIND, WIX_CLI_PROVIDER } from "@/lib/wix-cli-session";
import type { SiteRow } from "@/lib/sites";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const COMMIT = "3f786850e387550fdab836ed7e6dc881de23001b";
const TARGET_SHA = "4a897961f4986610ebc948fe8f7dd992ef34112c";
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
      secret: { refreshToken: "refresh-token-fixture-0123456789", userInfo: { userId: USER_ID, email: "owner@example.test" } },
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
      const response = fixture.route?.(call) ?? answer(call);
      if (!response) throw new Error(`unexpected request: ${call.method} ${call.url}`);
      return response;
    }),
  );
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  env.clear();
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  calls = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("publishing a Wix workspace change in the tenant container", () => {
  it("issues a single-use grant for the approved commit and records commit, time, result and URL", async () => {
    const fixture = await world();
    stubFetch(fixture, (call) => {
      if (call.url === "https://workspace.invalid/v1/workspace/publish") {
        return json({
          state: "succeeded",
          url: "https://www.fixture.test/",
          commit: COMMIT,
          detail: null,
          dryRun: false,
          grantId: "ignored",
          pushed: true,
        });
      }
      return undefined;
    });
    const before = Date.now();
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { release, error } = await startRelease(fixture.database, site, proposal, "owner");

    expect(error).toBeNull();
    expect(release).toMatchObject({
      state: "succeeded",
      sha: COMMIT,
      publishedUrl: "https://www.fixture.test/",
      kind: "release",
    });
    expect(release?.finishedAt).toBeTruthy();

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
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

    const grant = await readPublishGrant(fixture.database, body.grant.id);
    expect(grant).toMatchObject({
      status: "succeeded",
      commit: COMMIT,
      tenant: "tenant-a",
      siteId: "site-a",
      releaseId: release!.id,
      dryRun: false,
    });
    expect(Date.parse(grant!.expiresAt) - Date.parse(grant!.createdAt)).toBeLessThanOrEqual(10 * 60_000);
    const storedProposal = await readProposal(fixture.database, "proposal-1");
    expect(storedProposal?.status).toBe("released");
    const storedRelease = await readRelease(fixture.database, release!.id);
    expect(storedRelease?.publishedUrl).toBe("https://www.fixture.test/");
    const row = fixture.sqlite.prepare("SELECT published_url, finished_at FROM site_releases WHERE id = ?").get(release!.id) as {
      published_url: string;
      finished_at: string;
    };
    expect(row.published_url).toBe("https://www.fixture.test/");
    expect(row.finished_at).toBeTruthy();
  });

  it("dryRun sends a dry-run grant and records the result without a live change", async () => {
    const fixture = await world();
    stubFetch(fixture, (call) => {
      if (call.url.endsWith("/publish")) {
        return json({ state: "succeeded", url: null, commit: COMMIT, detail: null, dryRun: true, pushed: false });
      }
      return undefined;
    });
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { release, error } = await startRelease(fixture.database, site, proposal, "owner", null, undefined, { dryRun: true });
    expect(error).toBeNull();
    expect(release?.state).toBe("succeeded");
    expect(release?.publishedUrl).toBeNull();
    const grantBody = calls[0]!.body as { grant: { id: string; dryRun: boolean } };
    expect(grantBody.grant.dryRun).toBe(true);
    const grant = await readPublishGrant(fixture.database, grantBody.grant.id);
    expect(grant?.dryRun).toBe(true);
  });

  it("records a failed container publish as a failed release and grant, with no URL", async () => {
    const fixture = await world();
    stubFetch(fixture, (call) => {
      if (call.url.endsWith("/publish")) {
        return json({
          state: "failed",
          url: null,
          commit: COMMIT,
          detail: "wix release failed (exit 1): publish refused",
          dryRun: false,
        });
      }
      return undefined;
    });
    const proposal = (await readProposal(fixture.database, "proposal-1"))!;
    const { release, error } = await startRelease(fixture.database, site, proposal, "owner");
    expect(error).toContain("wix release failed");
    expect(release?.state).toBe("failed");
    expect(release?.publishedUrl ?? null).toBeNull();
    expect(release?.detail).toContain("wix release failed");
    const grantRow = fixture.sqlite.prepare("SELECT id FROM publish_grants LIMIT 1").get() as { id: string };
    const grant = await readPublishGrant(fixture.database, grantRow.id);
    expect(grant?.status).toBe("failed");
    expect(grant?.resultDetail).toContain("wix release failed");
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

describe("rolling back a Wix workspace site in the container", () => {
  it("publishes the earlier commit the same way with a fresh grant and a rollback release row", async () => {
    const fixture = await world({ proposal: false });
    fixture.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind) VALUES ('rel-live', 'site-a', NULL, 'weareheadless/fixture-site', 'main', ?, 'succeeded', '2026-12-17T15:00:00Z', '2026-12-17T15:04:00Z', 'release')",
      )
      .run(TARGET_SHA);
    stubFetch(fixture, (call) => {
      if (call.url.endsWith("/publish")) {
        return json({
          state: "succeeded",
          url: "https://www.fixture.test/older",
          commit: TARGET_SHA,
          detail: null,
          dryRun: false,
          pushed: false,
        });
      }
      return undefined;
    });
    const target = (await readRelease(fixture.database, "rel-live"))!;
    const { release, error } = await rollbackRelease(fixture.database, site, target, "owner");
    expect(error).toBeNull();
    expect(release).toMatchObject({
      kind: "rollback",
      restores: "rel-live",
      sha: TARGET_SHA,
      state: "succeeded",
      publishedUrl: "https://www.fixture.test/older",
    });
    expect(calls).toHaveLength(1);
    const body = calls[0]!.body as { grant: { tenant: string; commit: string; id: string } };
    expect(body.grant.tenant).toBe("tenant-a");
    expect(body.grant.commit).toBe(TARGET_SHA);
    const grant = await readPublishGrant(fixture.database, body.grant.id);
    expect(grant).toMatchObject({ commit: TARGET_SHA, releaseId: release!.id, status: "succeeded" });
    const stored = fixture.sqlite.prepare("SELECT kind, restores, published_url FROM site_releases WHERE id = ?").get(release!.id) as {
      kind: string;
      restores: string;
      published_url: string;
    };
    expect(stored).toEqual({ kind: "rollback", restores: "rel-live", published_url: "https://www.fixture.test/older" });
  });
});

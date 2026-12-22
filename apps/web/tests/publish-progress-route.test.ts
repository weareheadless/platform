import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  auth: { ok: true, claims: { sub: "cust-1" } } as
    | { ok: boolean; status?: number; message?: string; claims?: { sub: string } },
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/tenant-gateway-auth", () => ({
  verifyGatewayRequest: async (_request: Request, scope?: string) =>
    state.auth.ok && scope === "write" && state.auth.claims
      ? state.auth
      : { ok: false, status: 401, message: "Unauthorized" },
}));

import { POST } from "@/app/api/internal/publish-progress/route";
import { issuePublishGrant } from "@/lib/publish-grants";
import { readRelease } from "@/lib/site-release";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const COMMIT = "3f786850e387550fdab836ed7e6dc881de23001b";
const REPO = "weareheadless/site-route-site";

async function seed() {
  const created = testDatabase();
  state.database = created.database;
  seedCustomer(created.sqlite, "cust-1");
  created.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, code_repo, created_at, updated_at) VALUES ('site-r', 'cust-1', 'Route', 'https://route.weareheadless.site', 'ready', 'emdash', 'platform', NULL, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(REPO);
  created.sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, kind, source) VALUES ('rel-r', 'site-r', NULL, ?, 'main', ?, 'running', 'owner', '2026-12-22T10:00:00Z', 'release', 'container')",
    )
    .run(REPO, COMMIT);
  const grant = await issuePublishGrant(created.database, {
    tenant: "cust-1",
    siteId: "site-r",
    commit: COMMIT,
    releaseId: "rel-r",
  });
  return { ...created, grantId: grant.id };
}

function report(body: unknown): Promise<Response> {
  return POST(
    new Request("https://app.weareheadless.com/api/internal/publish-progress", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  state.auth = { ok: true, claims: { sub: "cust-1" } };
});

describe("POST /api/internal/publish-progress", () => {
  it("refuses an unauthorized write and writes only the grant's release", async () => {
    const { grantId, database } = await seed();
    state.auth = { ok: false };
    expect((await report({ grantId, step: "verify", status: "running" })).status).toBe(401);
    state.auth = { ok: true, claims: { sub: "cust-1" } };

    const wrongTenant = await report({
      grantId,
      step: "verify",
      status: "running",
      tenant: "cust-other",
    });
    expect(wrongTenant.status).toBe(200);
    expect(await wrongTenant.json()).toEqual({ ok: true, applied: true });
    const release = await readRelease(database, "rel-r");
    expect(release?.progress).toMatchObject({ step: "verify", status: "running" });

    const unknown = await report({ grantId: "nope", step: "build", status: "running" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "unknown_grant" });
    const invalid = await report({ grantId, step: "deploy", status: "running" });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_step" });
    const notJson = await POST(
      new Request("https://app.weareheadless.com/api/internal/publish-progress", {
        method: "POST",
        body: "not-json",
      }),
    );
    expect(notJson.status).toBe(400);
  });

  it("stores a real failure detail and ignores a later rewind", async () => {
    const { grantId, database } = await seed();
    const failed = await report({
      grantId,
      step: "build",
      status: "failed",
      detail: "npm run build failed: error",
    });
    expect(await failed.json()).toEqual({ ok: true, applied: true });
    const late = await report({
      grantId,
      step: "verify",
      status: "running",
    });
    expect(await late.json()).toEqual({ ok: true, applied: false });
    expect((await readRelease(database, "rel-r"))?.progress).toMatchObject({
      step: "build",
      status: "failed",
      detail: "npm run build failed: error",
    });
  });
});

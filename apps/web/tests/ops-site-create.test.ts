import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({
  database: null as unknown,
  sqlite: null as import("better-sqlite3").Database | null,
  started: [] as unknown[][],
  jobs: [] as unknown[],
}));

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
/* Provisioning itself is the owner flow's and is not run here: the route must hand it exactly
   what the owner's action hands it. */
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  newSiteId: async () => "smoke-probe-1a2b",
  startSiteCreation: async (...args: unknown[]) => {
    state.started.push(args);
  },
  readDesigns: async () => ({ atelier: { name: "Atelier" } }),
}));
vi.mock("@/lib/site-jobs", () => ({
  enqueueSiteJob: async (job: unknown) => {
    state.jobs.push(job);
    return "queued";
  },
}));

import { POST } from "@/app/api/ops/site-create/route";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";

function request(body: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/ops/site-create", { method: "POST", headers, body: JSON.stringify(body) });
}

describe("POST /api/ops/site-create", () => {
  beforeEach(() => {
    env.clear();
    env.set("OPS_TOKEN", OPS);
    const made = testDatabase();
    seedCustomer(made.sqlite, "weareheadless");
    state.database = made.database;
    state.sqlite = made.sqlite;
    state.started = [];
    state.jobs = [];
  });
  afterEach(() => vi.restoreAllMocks());

  it("refuses a missing or wrong ops token", async () => {
    expect((await POST(request({ customerId: "weareheadless", name: "Smoke Probe" }, null))).status).toBe(403);
    expect((await POST(request({ customerId: "weareheadless", name: "Smoke Probe" }, "nope"))).status).toBe(403);
    expect(state.started).toEqual([]);
  });

  it("refuses an unknown customer and starts nothing", async () => {
    const answer = await POST(request({ customerId: "nobody", name: "Smoke Probe" }));
    expect(answer.status).toBe(404);
    expect(state.started).toEqual([]);
    expect(state.jobs).toEqual([]);
  });

  it("starts the site through the owner's path and answers what it made", async () => {
    const answer = await POST(request({ customerId: "weareheadless", name: "Smoke Probe" }));
    expect(answer.status).toBe(202);
    // The owner's action: startSiteCreation(customerId, siteId, name, brief, "auto"), then the job.
    expect(state.started).toEqual([["weareheadless", "smoke-probe-1a2b", "Smoke Probe", null, "auto"]]);
    expect(state.jobs).toEqual([{ kind: "site-create", siteId: "smoke-probe-1a2b" }]);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      siteId: "smoke-probe-1a2b",
      repository: "weareheadless/smoke-probe-1a2b-site",
      url: "https://smoke-probe-1a2b.weareheadless.site",
    });
    expect(typeof body.status).toBe("string");
  });

  it("creates a new customer through the sign-up path's createCustomer, without a Clerk org", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue("abc123de-0000-4000-8000-000000000000");
    const answer = await POST(request({ newCustomer: { name: "Smoke Probe" }, name: "Smoke Probe" }));
    expect(answer.status).toBe(202);
    expect(await answer.json()).toMatchObject({ customerId: "smoke-probe-abc123", siteId: "smoke-probe-1a2b" });
    expect(state.started).toEqual([["smoke-probe-abc123", "smoke-probe-1a2b", "Smoke Probe", null, "auto"]]);
    const sqlite = state.sqlite!;
    expect(sqlite.prepare("SELECT name, status FROM customers WHERE id = 'smoke-probe-abc123'").get()).toEqual({ name: "Smoke Probe", status: "active" });
    const bindings = sqlite.prepare("SELECT system, value FROM bindings WHERE customer_id = 'smoke-probe-abc123' ORDER BY system").all();
    expect(bindings).toEqual([{ system: "editorial_tenant", value: "smoke-probe-abc123" }]);
    expect(sqlite.prepare("SELECT step, state FROM tenant_provisioning WHERE customer_id = 'smoke-probe-abc123'").all()).toContainEqual({
      step: "crawlseo_project",
      state: expect.any(String),
    });
  });

  it("refuses a new customer whose id already exists and starts nothing", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue("abc123de-0000-4000-8000-000000000000");
    seedCustomer(state.sqlite!, "smoke-probe-abc123");
    const answer = await POST(request({ newCustomer: { name: "Smoke Probe" }, name: "Smoke Probe" }));
    expect(answer.status).toBe(409);
    expect(state.started).toEqual([]);
    expect(state.jobs).toEqual([]);
  });

  it("refuses both or neither of customerId and newCustomer", async () => {
    expect((await POST(request({ name: "Smoke Probe" }))).status).toBe(400);
    expect((await POST(request({ customerId: "weareheadless", newCustomer: { name: "X" }, name: "Smoke Probe" }))).status).toBe(400);
  });

  it("passes a brief through unchanged", async () => {
    await POST(request({ customerId: "weareheadless", name: "Smoke Probe", brief: "A probe." }));
    expect(state.started[0]?.[3]).toBe("A probe.");
  });

  it("passes a known design and rejects an unknown design", async () => {
    const answer = await POST(request({ customerId: "weareheadless", name: "Smoke Probe", design: "atelier" }));
    expect(answer.status).toBe(202);
    expect(state.started[0]?.[4]).toBe("atelier");
    state.started = [];
    const rejected = await POST(request({ customerId: "weareheadless", name: "Smoke Probe", design: "missing" }));
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({ error: "unknown_design" });
    expect(state.started).toEqual([]);
  });
});

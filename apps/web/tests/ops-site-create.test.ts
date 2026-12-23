import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({
  database: null as unknown,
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

  it("passes a brief through unchanged", async () => {
    await POST(request({ customerId: "weareheadless", name: "Smoke Probe", brief: "A probe." }));
    expect(state.started[0]?.[3]).toBe("A probe.");
  });
});

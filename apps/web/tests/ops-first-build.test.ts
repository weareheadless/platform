import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({
  database: null as unknown,
  sqlite: null as import("better-sqlite3").Database | null,
  jobs: [] as unknown[],
  eligible: true,
  eligibleCalls: [] as string[],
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
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  firstBuildEligible: async (site: { id: string }) => {
    state.eligibleCalls.push(site.id);
    return state.eligible;
  },
}));
vi.mock("@/lib/site-jobs", () => ({
  enqueueSiteJob: async (job: unknown) => {
    state.jobs.push(job);
    return "queued";
  },
}));

import { POST } from "@/app/api/ops/first-build/route";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";

function request(body: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/ops/first-build", { method: "POST", headers, body: JSON.stringify(body) });
}

function world(): void {
  const { database, sqlite } = testDatabase();
  seedCustomer(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, brief, brief_used_at) VALUES ('site-a', 'tenant-a', 'Fixture', 'https://a.example.com', 'ready', 'emdash', 'A fixture business.', NULL)",
    )
    .run();
  state.database = database;
  state.sqlite = sqlite;
  state.jobs = [];
  state.eligible = true;
  state.eligibleCalls = [];
}

beforeEach(() => {
  env.clear();
  env.set("OPS_TOKEN", OPS);
  world();
});
afterEach(() => vi.restoreAllMocks());

describe("POST /api/ops/first-build", () => {
  it("refuses a missing or wrong ops token and queues nothing", async () => {
    expect((await POST(request({ customerId: "tenant-a", siteId: "site-a" }, null))).status).toBe(403);
    expect((await POST(request({ customerId: "tenant-a", siteId: "site-a" }, "wrong"))).status).toBe(403);
    expect(state.jobs).toEqual([]);
  });

  it("answers 404 for a site that is not that customer's", async () => {
    expect((await POST(request({ customerId: "tenant-b", siteId: "site-a" }))).status).toBe(404);
    expect((await POST(request({ customerId: "tenant-a", siteId: "missing" }))).status).toBe(404);
  });

  it("refuses each ineligible reason with 409 and starts nothing", async () => {
    const sqlite = state.sqlite!;
    sqlite.prepare("UPDATE sites SET status = 'creating' WHERE id = 'site-a'").run();
    let answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: "not ready" });

    sqlite.prepare("UPDATE sites SET status = 'ready', brief = NULL WHERE id = 'site-a'").run();
    answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: "no brief" });

    sqlite.prepare("UPDATE sites SET brief = 'A brief.', brief_used_at = '2026-12-01T00:00:00Z' WHERE id = 'site-a'").run();
    answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: "first build already ran" });

    sqlite.prepare("UPDATE sites SET brief_used_at = NULL WHERE id = 'site-a'").run();
    state.eligible = false;
    answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: "not an untouched template site" });
    expect(state.jobs).toEqual([]);
  });

  it("queues one first-build job with the operator author", async () => {
    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(202);
    expect(await answer.json()).toEqual({ queued: true });
    expect(state.jobs).toEqual([{ kind: "first-build", siteId: "site-a", author: "weareheadless" }]);
    expect(state.eligibleCalls).toEqual(["site-a"]);
  });
});

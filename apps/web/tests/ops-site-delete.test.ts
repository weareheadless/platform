import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, deleted: [] as unknown[][] }));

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
/* The deletion itself is the owner's path and is not run here: the route must hand it exactly
   what the owner's delete action hands it. */
vi.mock("@/lib/site-deletion", () => ({
  deleteSiteForCustomer: async (...args: unknown[]) => {
    state.deleted.push(args.slice(1));
    return { nextSiteId: "other-site" };
  },
}));

import { POST } from "@/app/api/ops/site-delete/route";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const request = (body: unknown, token: string | null = OPS) =>
  new Request("https://platform.test/api/ops/site-delete", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });

describe("POST /api/ops/site-delete", () => {
  beforeEach(() => {
    env.clear();
    env.set("OPS_TOKEN", OPS);
    const made = testDatabase();
    seedCustomer(made.sqlite, "tenant-a");
    seedCustomer(made.sqlite, "tenant-b");
    made.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')").run();
    state.database = made.database;
    state.deleted = [];
  });

  it("refuses a missing or wrong ops token", async () => {
    expect((await POST(request({ customerId: "tenant-a", siteId: "site-a" }, null))).status).toBe(403);
    expect((await POST(request({ customerId: "tenant-a", siteId: "site-a" }, "nope"))).status).toBe(403);
    expect(state.deleted).toEqual([]);
  });

  it("refuses a site that is not that customer's", async () => {
    expect((await POST(request({ customerId: "tenant-b", siteId: "site-a" }))).status).toBe(404);
    expect(state.deleted).toEqual([]);
  });

  it("deletes through deleteSiteForCustomer", async () => {
    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ deleted: "site-a", nextSiteId: "other-site" });
    expect(state.deleted).toEqual([["tenant-a", "site-a"]]);
  });
});

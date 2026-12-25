import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, calls: [] as Array<[string, boolean]> }));

vi.mock("@/lib/env", () => ({
  requireSetting: async (name: string) => env.get(name) ?? "",
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  setIndexable: async (siteId: string, indexable: boolean) => { state.calls.push([siteId, indexable]); },
}));

import { POST } from "@/app/api/ops/site-indexable/route";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
function request(body: unknown, token: string | null = OPS) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/ops/site-indexable", { method: "POST", headers, body: JSON.stringify(body) });
}
beforeEach(() => {
  const made = testDatabase();
  seedCustomer(made.sqlite, "tenant-a");
  made.sqlite.prepare("INSERT INTO sites (id, customer_id, name, url, status, provider) VALUES ('site-a', 'tenant-a', 'Site', 'https://a.example.com', 'ready', 'emdash')").run();
  state.database = made.database;
  state.calls = [];
  env.set("OPS_TOKEN", OPS);
});

describe("POST /api/ops/site-indexable", () => {
  it("refuses an invalid token", async () => {
    expect((await POST(request({ customerId: "tenant-a", siteId: "site-a", indexable: true }, "wrong"))).status).toBe(403);
  });
  it("validates required body fields", async () => {
    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "invalid_body" });
  });
  it("returns 404 when the site is missing or belongs to another customer", async () => {
    expect((await POST(request({ customerId: "other", siteId: "site-a", indexable: false }))).status).toBe(404);
    expect((await POST(request({ customerId: "tenant-a", siteId: "missing", indexable: false }))).status).toBe(404);
  });
  it("sets indexability and returns the requested value", async () => {
    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a", indexable: false }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true, siteId: "site-a", indexable: false });
    expect(state.calls).toEqual([["site-a", false]]);
  });
});

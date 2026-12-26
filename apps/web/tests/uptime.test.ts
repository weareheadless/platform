import { describe, expect, it, vi } from "vitest";
import { checkSites, publicUrl } from "../src/lib/uptime";
import { testDatabase, seedCustomer } from "./fixtures/fake-d1";
import type { D1Database } from "../src/lib/d1";

describe("site uptime", () => {
  it("chooses public URLs", () => {
    expect(publicUrl({ domain: "live.test", domain_status: "active", url: "https://old.test" })).toBe("https://live.test/");
    expect(publicUrl({ domain: "pending.test", domain_status: "pending", url: "https://old.test" })).toBe("https://old.test");
    expect(publicUrl({ domain: "pending.test", domain_status: "pending", url: null })).toBeNull();
  });

  it("checks URLs with bounded safe requests and persists consecutive failures", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "c");
    sqlite.prepare("INSERT INTO sites (id,customer_id,status,url) VALUES ('s','c','ready','https://site.test')").run();
    let mode: "bad" | "good" = "bad";
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.headers).toEqual({ "user-agent": "WeAreHeadless/uptime" });
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: mode === "bad" ? 503 : 200 });
    });
    const first = await checkSites(database as unknown as D1Database, { fetch: fetcher }, Date.parse("2026-12-01T00:00:00Z"));
    expect(first).toEqual({ checked: 1, down: 1 });
    await checkSites(database as unknown as D1Database, { fetch: fetcher }, Date.parse("2026-12-01T00:05:00Z"));
    expect(sqlite.prepare("SELECT failures,down_since,error FROM site_uptime").get()).toEqual({
      failures: 2, down_since: "2026-12-01T00:00:00.000Z", error: "HTTP 503",
    });
    mode = "good";
    expect(await checkSites(database as unknown as D1Database, { fetch: fetcher })).toEqual({ checked: 1, down: 0 });
    expect(sqlite.prepare("SELECT failures,down_since,error FROM site_uptime").get()).toEqual({ failures: 0, down_since: null, error: null });
  });

  it("accepts redirects and marks network throws unreachable", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "c");
    sqlite.prepare("INSERT INTO sites (id,customer_id,status,url) VALUES ('s','c','ready','https://site.test')").run();
    expect((await checkSites(database as unknown as D1Database, { fetch: async () => new Response(null, { status: 301 }) })).down).toBe(0);
    const result = await checkSites(database as unknown as D1Database, { fetch: async () => { throw new Error("offline"); } });
    expect(result.down).toBe(1);
    expect(sqlite.prepare("SELECT error FROM site_uptime").get()).toEqual({ error: "unreachable: offline" });
  });

  it("skips retired customer sites and non-ready sites", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "retired");
    sqlite.prepare("UPDATE customers SET status='retired' WHERE id='retired'").run();
    seedCustomer(sqlite, "active");
    sqlite.prepare("INSERT INTO sites (id,customer_id,status,url) VALUES ('a','active','ready','https://a.test'),('b','active','creating','https://b.test'),('c','retired','ready','https://c.test')").run();
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    expect(await checkSites(database as unknown as D1Database, { fetch: fetcher })).toEqual({ checked: 1, down: 0 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
  config: async () => Object.fromEntries(env),
}));

import { CloudflareError, HOSTS_KV, SITES_NAMESPACE, type Cloudflare } from "@platform/sites";

import type { D1Database } from "@/lib/d1";
import {
  ciceroAdapter,
  cloudflareAdapter,
  crawlseoAdapter,
  editorialAdapter,
  d1Adapter,
  githubAdapter,
  QUARANTINE_DAYS,
  readReconcileSummary,
  reconcile,
  type Adapter,
  type Resource,
} from "@/lib/reconciler";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T04:41:00Z");

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: D1Database;
type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let handler: (call: Call) => { status?: number; body?: unknown };

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  database = made.database as unknown as D1Database;
  env.clear();
  env.set("CRAWLSEO_URL", "https://crawlseo.test");
  env.set("PLATFORM_INTERNAL_TOKEN", "internal-fixture");
  env.set("STRIPE_SECRET_KEY", "sk_test_fixture");
  calls = [];
  handler = () => ({ body: {} });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const call = { url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const answer = handler(call);
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  });
});

function seedSite(id: string, customerId: string, hosting = "platform"): void {
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', ?, ?, 'x', 'x')")
    .run(id, customerId, id, `https://${id}.test`, hosting === "platform" ? "emdash" : "wix", hosting);
}

/** A fake Cloudflare client: answers by method and path, records every call. */
function fakeCloudflare(routes: Record<string, unknown>): { cf: Cloudflare; seen: string[] } {
  const seen: string[] = [];
  const cf = {
    async call(method: string, path: string) {
      seen.push(`${method} ${path}`);
      const key = `${method} ${path}`;
      if (key in routes) {
        const value = routes[key];
        if (value instanceof Error) throw value;
        return typeof value === "function" ? (value as () => unknown)() : value;
      }
      if (method === "DELETE") return null;
      throw new CloudflareError(`no route ${key}`, 404, []);
    },
  } as unknown as Cloudflare;
  return { cf, seen };
}

describe("cloudflare adapter", () => {
  it("lists only the platform's names, with their owner, and skips expiring labels", async () => {
    const { cf } = fakeCloudflare({
      "GET /d1/database?name=wh-site-&per_page=100": [
        { name: "wh-site-alpha", created_at: "2026-11-01T00:00:00Z" },
        { name: "headless-platform" },
      ],
      "GET /r2/buckets?name_contains=wh-site-&per_page=1000": { buckets: [{ name: "wh-site-alpha-media", creation_date: "2026-11-01" }, { name: "wh-site-alpha-other" }] },
      [`GET /workers/dispatch/namespaces/${SITES_NAMESPACE}/scripts`]: [{ id: "wh-site-alpha", modified_on: "2026-12-01" }],
      "GET /workers/scripts": [{ id: "wh-site-alpha" }, { id: "wh-site-old" }, { id: "wh-dispatch" }],
      [`GET /storage/kv/namespaces/${HOSTS_KV}/keys?limit=1000`]: [
        { name: "canonical:alpha" },
        { name: "ops:domain-switch:alpha" },
        { name: "alpha.example" },
        { name: "rabc.review.weareheadless.site", expiration: 1 },
      ],
      [`GET /storage/kv/namespaces/${HOSTS_KV}/values/alpha.example`]: "alpha",
    });
    const listed = await cloudflareAdapter(cf).list();
    expect(listed.map((resource) => [resource.name, resource.owner.id])).toEqual([
      ["d1:wh-site-alpha", "alpha"],
      ["r2:wh-site-alpha-media", "alpha"],
      ["script:wh-site-alpha", "alpha"],
      ["script:wh-site-old", "old"],
      ["kv:canonical:alpha", "alpha"],
      ["kv:ops:domain-switch:alpha", "alpha"],
      ["kv:alpha.example", "alpha"],
    ]);
    expect(listed.find((resource) => resource.name === "script:wh-site-alpha")?.lastActivity).toBe("2026-12-01");
  });

  it("deletes each kind through the API and treats a missing resource as gone", async () => {
    let objects = [{ key: "a.jpg" }];
    const { cf, seen } = fakeCloudflare({
      "GET /d1/database?name=wh-site-old&per_page=100": [{ name: "wh-site-old", uuid: "uuid-old" }],
      "GET /r2/buckets/wh-site-old-media/objects?per_page=1000": () => {
        const batch = objects;
        objects = [];
        return batch;
      },
      [`DELETE /workers/dispatch/namespaces/${SITES_NAMESPACE}/scripts/wh-site-old?force=true`]: new CloudflareError("gone", 404, []),
    });
    const adapter = cloudflareAdapter(cf);
    await adapter.delete("d1:wh-site-old");
    await adapter.delete("r2:wh-site-old-media");
    await adapter.delete("script:wh-site-old");
    await adapter.delete("kv:old.example");
    expect(seen.filter((call) => call.startsWith("DELETE"))).toEqual([
      "DELETE /d1/database/uuid-old",
      "DELETE /r2/buckets/wh-site-old-media/objects/a.jpg",
      "DELETE /r2/buckets/wh-site-old-media",
      `DELETE /workers/dispatch/namespaces/${SITES_NAMESPACE}/scripts/wh-site-old?force=true`,
      "DELETE /workers/scripts/wh-site-old?force=true",
      `DELETE /storage/kv/namespaces/${HOSTS_KV}/values/old.example`,
    ]);
    await expect(adapter.delete("zone:x")).rejects.toThrow("not a Cloudflare name");
  });
});

describe("github adapter", () => {
  it("lists the owner's unarchived <siteId>-site repositories across pages, and archives on delete", async () => {
    const page1 = Array.from({ length: 100 }, (_, index) => ({ name: `filler-${index}`, owner: { login: "weareheadless" }, archived: false, pushed_at: null }));
    page1[0] = { name: "alpha-site", owner: { login: "weareheadless" }, archived: false, pushed_at: "2026-12-02T00:00:00Z" } as never;
    handler = (call) => {
      if (call.url.endsWith("&page=1")) return { body: page1 };
      if (call.url.endsWith("&page=2"))
        return {
          body: [
            { name: "old-site", owner: { login: "weareheadless" }, archived: true, pushed_at: null },
            { name: "beta-site", owner: { login: "someone-else" }, archived: false, pushed_at: null },
            { name: "gamma-site", owner: { login: "weareheadless" }, archived: false, pushed_at: null },
          ],
        };
      if (call.method === "PATCH" && call.url.endsWith("/gone-site")) return { status: 404 };
      return { body: {} };
    };
    const adapter = githubAdapter("ghp_fixture", "weareheadless");
    const listed = await adapter.list();
    expect(listed.map((resource) => [resource.name, resource.owner.id, resource.lastActivity])).toEqual([
      ["weareheadless/alpha-site", "alpha", "2026-12-02T00:00:00Z"],
      ["weareheadless/gamma-site", "gamma", null],
    ]);
    await adapter.delete("weareheadless/gamma-site");
    await adapter.delete("weareheadless/gone-site");
    const patches = calls.filter((call) => call.method === "PATCH");
    expect(patches.map((call) => [call.url, call.body])).toEqual([
      ["https://api.github.com/repos/weareheadless/gamma-site", { archived: true }],
      ["https://api.github.com/repos/weareheadless/gone-site", { archived: true }],
    ]);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });
});

describe("crawlseo adapter", () => {
  it("lists platform projects by customer and retires one through the tenant endpoint", async () => {
    handler = (call) => {
      if (call.url.endsWith("/api/internal/platform/projects"))
        return { body: { items: [{ externalProjectId: "platform:cust-a" }, { externalProjectId: "atelier-harmonie" }, { externalProjectId: null }, { externalProjectId: "platform:" }] } };
      if (call.method === "DELETE" && call.url.endsWith("/tenants/cust-gone")) return { status: 404, body: { error: "not found" } };
      return { body: { retired: true } };
    };
    const adapter = crawlseoAdapter();
    expect((await adapter.list()).map((resource) => [resource.name, resource.owner])).toEqual([["platform:cust-a", { kind: "customer", id: "cust-a" }]]);
    await adapter.delete("platform:cust-a");
    await adapter.delete("platform:cust-gone");
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url)).toEqual([
      "https://crawlseo.test/api/internal/platform/tenants/cust-a",
      "https://crawlseo.test/api/internal/platform/tenants/cust-gone",
    ]);
    await expect(adapter.delete("atelier-harmonie")).rejects.toThrow("not a platform project");
  });
});

describe("editorial and cicero adapters (report-only)", () => {
  it("lists Editorial tenants by the customer that names them, and never deletes, even with deletes on", async () => {
    env.set("EDITORIAL_URL", "https://editorial.test");
    env.set("EDITORIAL_TOKEN", "editorial-fixture");
    seedCustomer(sqlite, "cust-a");
    sqlite.prepare("INSERT INTO bindings (customer_id, system, value) VALUES ('cust-a', 'editorial_tenant', 'issued-tenant')").run();
    handler = (call) =>
      call.url === "https://editorial.test/v1/tenants"
        ? { body: { items: [
            { tenant: "issued-tenant", posts: 2, lastActivityAt: "2026-12-20T00:00:00Z" },
            { tenant: "cust-a", posts: 1, lastActivityAt: null },
            { tenant: "gone-customer", posts: 4, lastActivityAt: "2026-10-01T00:00:00Z" },
          ] } }
        : { status: 404 };
    const adapter = editorialAdapter(database);
    expect((await adapter.list()).map((resource) => [resource.name, resource.owner.id, resource.lastActivity])).toEqual([
      ["issued-tenant", "cust-a", "2026-12-20T00:00:00Z"],
      ["cust-a", "cust-a", null],
      ["gone-customer", "gone-customer", "2026-10-01T00:00:00Z"],
    ]);
    await reconcile(database, [adapter], { now: T0, deletes: true });
    const late = await reconcile(database, [adapter], { now: T0 + 30 * DAY, deletes: true });
    expect(late.orphans).toMatchObject([{ service: "editorial", name: "gone-customer", due: true, result: null }]);
    expect(calls.filter((call) => call.method === "DELETE")).toEqual([]);
  });

  it("reports Cicero as unlisted until it serves a brand list, then names brands by customer id", async () => {
    const report = await reconcile(database, [ciceroAdapter()], { now: T0 });
    expect(report.errors).toEqual([{ service: "cicero", error: expect.stringContaining("no brand list API") }]);
    env.set("CICERO_URL", "https://cicero.test");
    env.set("CICERO_TOKEN", "cicero-fixture");
    handler = () => ({ body: { items: [{ brand: "cust-a", lastActivityAt: "2026-12-01T00:00:00Z" }, { brand: "" }] } });
    expect(await ciceroAdapter().list()).toEqual([{ name: "cust-a", owner: { kind: "customer", id: "cust-a" }, lastActivity: "2026-12-01T00:00:00Z" }]);
    await expect(ciceroAdapter().delete("cust-a")).rejects.toThrow("report-only");
  });
});

describe("d1 adapter", () => {
  function seedOrphans(): void {
    seedCustomer(sqlite, "cust-a");
    seedSite("site-a", "cust-a");
    sqlite.pragma("foreign_keys = OFF");
    sqlite.prepare("INSERT INTO photo_downloads (id, site_id, photo_id, download_location, status, updated_at) VALUES ('p1', 'site-gone', 'ph', 'loc', 'sent', '2026-11-03T00:00:00Z')").run();
    sqlite.prepare("INSERT INTO photo_downloads (id, site_id, photo_id, download_location, status, updated_at) VALUES ('p2', 'site-a', 'ph', 'loc', 'sent', 'x')").run();
    sqlite.prepare("INSERT INTO tenant_provisioning (customer_id, step, state, updated_at) VALUES ('cust-gone', 'crawlseo_project', 'done', '2026-11-04T00:00:00Z')").run();
    for (const site of ["site-gone", "site-tombstoned"]) {
      sqlite
        .prepare(
          "INSERT INTO ingest_records (site_id, source, external_id, revision, semantic_hash, content_hash, state_json, observed_at, accepted_at) VALUES (?, 's', 'e', 1, 'h', 'h', '{}', '2026-11-05T00:00:00Z', 'x')",
        )
        .run(site);
    }
    sqlite.prepare("INSERT INTO ingest_site_deletions (site_id, customer_id, deleted_at) VALUES ('site-tombstoned', 'cust-old', 'x')").run();
    sqlite.prepare("INSERT INTO subscriptions (id, site_id, customer_id, stripe_customer_id, stripe_subscription_id, status, updated_at) VALUES ('s1', NULL, 'cust-paid', 'cus_1', 'sub_live', 'active', 'x')").run();
    sqlite.pragma("foreign_keys = ON");
  }

  it("lists rows whose site or customer is gone, and leaves tombstoned evidence to the retention sweep", async () => {
    seedOrphans();
    const listed = await d1Adapter(database).list();
    expect(listed.map((resource) => resource.name).sort()).toEqual([
      "ingest:site-gone",
      "photo_downloads.site_id:site-gone",
      "subscriptions.customer_id:cust-paid",
      "tenant_provisioning.customer_id:cust-gone",
    ]);
    expect(listed.find((resource) => resource.name === "photo_downloads.site_id:site-gone")?.lastActivity).toBe("2026-11-03T00:00:00Z");
  });

  it("deletes the rows, tombstones evidence instead of deleting it, and refuses a live Stripe subscription", async () => {
    seedOrphans();
    const adapter = d1Adapter(database);
    await adapter.delete("photo_downloads.site_id:site-gone");
    await adapter.delete("tenant_provisioning.customer_id:cust-gone");
    await adapter.delete("ingest:site-gone");
    expect(sqlite.prepare("SELECT id FROM photo_downloads").all()).toEqual([{ id: "p2" }]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_provisioning").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_records WHERE site_id = 'site-gone'").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT site_id FROM ingest_site_deletions ORDER BY site_id").all()).toEqual([{ site_id: "site-gone" }, { site_id: "site-tombstoned" }]);

    handler = (call) => (call.url.includes("api.stripe.com") ? { body: { status: "active" } } : { body: {} });
    await expect(adapter.delete("subscriptions.customer_id:cust-paid")).rejects.toThrow("refused");
    handler = (call) => (call.url.includes("api.stripe.com") ? { body: { status: "canceled" } } : { body: {} });
    await adapter.delete("subscriptions.customer_id:cust-paid");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM subscriptions").get()).toEqual({ n: 0 });

    await expect(adapter.delete("sites.customer_id:cust-a")).rejects.toThrow("not a keyed table");
    await expect(adapter.delete("photo_downloads.site_id:x; DROP TABLE sites")).resolves.toBeUndefined();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sites").get()).toEqual({ n: 1 });
  });
});

describe("reconcile quarantine", () => {
  function fakeAdapter(resources: Resource[]): Adapter & { deleted: string[] } {
    const deleted: string[] = [];
    return {
      service: "fake",
      deleted,
      list: async () => resources,
      delete: async (name) => {
        deleted.push(name);
      },
      expected: (live) => [...live.sites.keys()].map((id) => `thing:${id}`),
    };
  }
  const orphan: Resource = { name: "thing:site-gone", owner: { kind: "site", id: "site-gone" }, lastActivity: null };

  it("records an orphan when first seen and deletes it only after 7 days, then never again", async () => {
    seedCustomer(sqlite, "cust-a");
    seedSite("site-a", "cust-a");
    const adapter = fakeAdapter([orphan, { name: "thing:site-a", owner: { kind: "site", id: "site-a" }, lastActivity: null }]);

    const first = await reconcile(database, [adapter], { now: T0, deletes: true });
    expect(first.orphans).toMatchObject([{ name: "thing:site-gone", firstSeen: "2026-12-01T04:41:00Z", due: false, result: null }]);
    expect(first.missing).toEqual([]);
    await reconcile(database, [adapter], { now: T0 + (QUARANTINE_DAYS - 1) * DAY, deletes: true });
    expect(adapter.deleted).toEqual([]);

    const due = await reconcile(database, [adapter], { now: T0 + QUARANTINE_DAYS * DAY, deletes: true });
    expect(adapter.deleted).toEqual(["thing:site-gone"]);
    expect(due.orphans[0]).toMatchObject({ due: true, result: "deleted" });
    expect(sqlite.prepare("SELECT deleted_at, result FROM reconcile_quarantine WHERE service = 'fake'").get()).toEqual({
      deleted_at: "2026-12-08T04:41:00Z",
      result: "deleted",
    });
    await reconcile(database, [adapter], { now: T0 + (QUARANTINE_DAYS + 1) * DAY, deletes: true });
    expect(adapter.deleted).toEqual(["thing:site-gone"]);
  });

  it("report-only never deletes, and an owner that reappears clears the record", async () => {
    const adapter = fakeAdapter([orphan]);
    await reconcile(database, [adapter], { now: T0 });
    const late = await reconcile(database, [adapter], { now: T0 + 30 * DAY });
    expect(adapter.deleted).toEqual([]);
    expect(late.deletes).toBe(false);
    expect(late.orphans[0]).toMatchObject({ due: true, result: null });
    expect(late.summary).toBe("report-only: 1 orphaned (1 due), 0 missing on live sites, 0 cleared");

    seedCustomer(sqlite, "cust-b");
    seedSite("site-gone", "cust-b");
    const back = await reconcile(database, [fakeAdapter([orphan])], { now: T0 + 31 * DAY });
    expect(back.cleared).toBe(1);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM reconcile_quarantine WHERE service = 'fake'").get()).toEqual({ n: 0 });
  });

  it("reports a live site's missing resource without creating it, records a failed delete, and keeps one summary line", async () => {
    seedCustomer(sqlite, "cust-a");
    seedSite("site-a", "cust-a");
    const failing: Adapter = { ...fakeAdapter([orphan]), delete: async () => Promise.reject(new Error("api down")) };
    const broken: Adapter = { service: "broken", list: async () => Promise.reject(new Error("no list")), delete: async () => undefined };
    await reconcile(database, [failing, broken], { now: T0, deletes: true });
    const report = await reconcile(database, [failing, broken], { now: T0 + QUARANTINE_DAYS * DAY, deletes: true });
    expect(report.missing).toEqual([{ service: "fake", name: "thing:site-a" }]);
    expect(report.orphans[0]).toMatchObject({ result: "error: api down" });
    expect(report.errors).toEqual([{ service: "broken", error: "no list" }]);
    expect(report.summary).toBe("1 orphaned (0 due, 0 deleted, 1 failed), 1 missing on live sites, 0 cleared; list failed: broken");
    expect(await readReconcileSummary(database)).toEqual({ at: "2026-12-08T04:41:00Z", summary: report.summary });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM reconcile_quarantine WHERE service = 'reconciler'").get()).toEqual({ n: 1 });
  });
});

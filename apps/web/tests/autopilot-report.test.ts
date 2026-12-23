import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLATFORM_EXECUTOR_ID,
  deliveryStatusFor,
  deployedUrlFor,
  reportSettledWork,
  workKindFor,
} from "../src/lib/autopilot-report";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const site = {
  id: "site-1",
  provider: "emdash" as const,
  domain: "www.example.com",
  url: "https://site.weareheadless.site",
};

const originalFetch = globalThis.fetch;
const originalUrl = process.env.CRAWLSEO_URL;
const originalToken = process.env.PLATFORM_INTERNAL_TOKEN;

function runWorld() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  sqlite
    .prepare(
      `INSERT INTO idea_runs (id, customer_id, site_id, opportunity_id, title, verdict, reason, instruction, created_at)
       VALUES ('run-1', 'tenant-a', 'site-1', 'op-1', 'Explain the deposit', 'accepted', 'It fits.', 'Add the deposit line.', '2026-12-21T10:00:00Z')`,
    )
    .run();
  return { database, sqlite };
}

function okFetch() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ schemaVersion: "1.0", opportunityId: "op-1", status: "delivered" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as never;
  return calls;
}

beforeEach(() => {
  process.env.CRAWLSEO_URL = "https://crawlseo.test";
  process.env.PLATFORM_INTERNAL_TOKEN = "platform-secret";
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.CRAWLSEO_URL;
  else process.env.CRAWLSEO_URL = originalUrl;
  if (originalToken === undefined) delete process.env.PLATFORM_INTERNAL_TOKEN;
  else process.env.PLATFORM_INTERNAL_TOKEN = originalToken;
});

describe("settled Implement-it reporting mapping", () => {
  it("maps verified/corrected to delivered, implemented to in_progress, unresolved to nothing", () => {
    expect(deliveryStatusFor("verified")).toBe("delivered");
    expect(deliveryStatusFor("corrected")).toBe("delivered");
    expect(deliveryStatusFor("implemented")).toBe("in_progress");
    expect(deliveryStatusFor("unresolved")).toBeNull();
  });

  it("reports content for our hosted CMS and external for a connector site", () => {
    expect(workKindFor({ provider: "emdash" }, "https://www.example.com/pricing")).toBe("content");
    expect(workKindFor({ provider: "wix" }, "https://www.example.com/pricing")).toBe("external");
    expect(workKindFor({ provider: "emdash" }, null)).toBe("external");
  });

  it("resolves a relative page against the site and keeps an absolute page", () => {
    expect(deployedUrlFor("/guides/playa", site)).toBe("https://www.example.com/guides/playa");
    expect(deployedUrlFor("https://www.example.com/buy/", site)).toBe("https://www.example.com/buy/");
    expect(deployedUrlFor(null, site)).toBe("https://www.example.com/");
  });
});

describe("reporting settled work to CrawlSEO", () => {
  it("posts to the platform work route with the page, status, summary and idea_run key", async () => {
    const calls = okFetch();
    const { database } = runWorld();
    const outcome = await reportSettledWork({
      database,
      customerId: "tenant-a",
      runId: "run-1",
      site,
      state: "verified",
      reason: "Checked after it went live: the change is right.",
      instruction: "Add the deposit line.",
      pageUrl: "/guides/playa",
    });

    expect(outcome.reported).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://crawlseo.test/api/internal/platform/projects/platform%3Atenant-a/opportunities/op-1/work",
    );
    expect(calls[0]?.init.method).toBe("POST");
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe("Bearer platform-secret");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      siteId: "platform:tenant-a",
      executorId: PLATFORM_EXECUTOR_ID,
      workKind: "content",
      status: "delivered",
      note: "Checked after it went live: the change is right.",
      deployedUrl: "https://www.example.com/guides/playa",
      idempotencyKey: "weareheadless:idea_run:run-1",
    });
  });

  it("reports an implemented-unverified turn as in_progress", async () => {
    const calls = okFetch();
    const { database } = runWorld();
    await reportSettledWork({
      database,
      customerId: "tenant-a",
      runId: "run-1",
      site,
      state: "implemented",
      reason: "The second look could not be made, so the change is not confirmed.",
      instruction: "Add the deposit line.",
      pageUrl: "/guides/playa",
    });
    expect(JSON.parse(String(calls[0]?.init.body)).status).toBe("in_progress");
  });

  it("reports a Wix change as external and uses the turn summary in the note", async () => {
    const calls = okFetch();
    const { database } = runWorld();
    await reportSettledWork({
      database,
      customerId: "tenant-a",
      runId: "run-1",
      site: { ...site, provider: "wix" },
      state: "corrected",
      reason: "Checked, corrected, and checked again: the change is right.",
      instruction: "Add the deposit line.",
      pageUrl: "/buy/",
    });
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body.workKind).toBe("external");
    expect(body.status).toBe("delivered");
    expect(body.deployedUrl).toBe("https://www.example.com/buy/");
  });

  it("reports nothing for an unresolved turn or an unconnected customer", async () => {
    const calls = okFetch();
    const { database, sqlite } = runWorld();
    const unresolved = await reportSettledWork({
      database, customerId: "tenant-a", runId: "run-1", site,
      state: "unresolved", reason: "Still wrong.", instruction: "x", pageUrl: "/x",
    });
    expect(unresolved.reported).toBe(false);
    expect(calls).toHaveLength(0);

    sqlite.prepare("DELETE FROM tenant_provisioning WHERE customer_id = 'tenant-a' AND step LIKE 'crawlseo%'").run();
    const unconnected = await reportSettledWork({
      database, customerId: "tenant-a", runId: "run-1", site,
      state: "verified", reason: "Right.", instruction: "x", pageUrl: "/x",
    });
    expect(unconnected).toEqual({ reported: false, reason: "not-connected" });
    expect(calls).toHaveLength(0);
  });

  it("keeps the settled result when CrawlSEO refuses the report", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: "opportunity is detected" }), { status: 409 })) as never;
    const { database } = runWorld();
    const outcome = await reportSettledWork({
      database, customerId: "tenant-a", runId: "run-1", site,
      state: "verified", reason: "Right.", instruction: "x", pageUrl: "/x",
    });
    expect(outcome.reported).toBe(false);
    expect(outcome).toMatchObject({ reason: "failed" });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

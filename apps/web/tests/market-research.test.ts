import { createHash } from "node:crypto";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { marketResearchLine, sweepMarketResearch, currentWeekKey } from "@/lib/market-research";
import { HttpEvidenceProviderClient, type ResearchRequestPayload } from "@/lib/evidence-client";
import type { ContentJobMapping } from "@/lib/content-job-mapping";
import type { OwnerContentContext } from "@/lib/content-job-context";
import type { ContentKind } from "@/lib/content-jobs";
import { seedBinding, seedCrawlseo, seedCustomer, seedProfile, seedTenant, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub, type StubRequest, type StubReply } from "./fixtures/http-stub";

const crawlseoMocks = vi.hoisted(() => ({ readSiteContext: vi.fn() }));
vi.mock("@/lib/crawlseo", () => ({ readSiteContext: crawlseoMocks.readSiteContext }));
const complete = vi.hoisted(() => vi.fn());
vi.mock("@/lib/llm", () => ({ llmSession: async () => complete }));

beforeEach(() => {
  complete.mockReset().mockImplementation(async ({ messages }) => {
    const input = JSON.parse(messages[1].content);
    return {
      provider: "OPENCODE", model: "deepseek-v4.1-flash", usage: null,
      message: { content: JSON.stringify({ categories: ["Neutral category"], geography: input.market }) },
    };
  });
  crawlseoMocks.readSiteContext.mockReset();
  crawlseoMocks.readSiteContext.mockRejectedValue(new Error("unexpected CrawlSEO call"));
});

function crawlerContext(overrides: Record<string, unknown> = {}) {
  return {
    siteId: "platform:tenant-a",
    domain: "fixture.invalid",
    language: "en",
    country: null,
    audience: null,
    topics: [],
    services: [],
    competitors: null,
    brandVoice: null,
    updatedAt: null,
    ...overrides,
  };
}

/**
 * The evidence provider's strict `researchRequest.context` shape, copied from
 * evidence-provider/src/contracts/research-run.ts:61-64. Any extra key is rejected on the wire.
 */
const PROVIDER_CONTEXT = z.strictObject({
  profileRevision: z.number().int().min(1),
  profileHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});

function hashFields(fields: unknown): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(fields)).digest("hex")}`;
}

function expectStrictProviderContext(body: ResearchRequestPayload): void {
  expect(Object.keys(body.context).sort()).toEqual(["profileHash", "profileRevision"]);
  expect(PROVIDER_CONTEXT.parse(body.context)).toEqual(body.context);
}

/** Monday 14 December 2026, 09:00 UTC: ISO week 2026-W51. */
const T0 = Date.parse("2026-12-14T09:00:00Z");
const TWO_MINUTES = 2 * 60_000;
const TWO_HOURS = 2 * 60 * 60_000;
const WEEK = "2026-W51";

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];

const stubs: Stub[] = [];

afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

async function stubFor(handler: (request: StubRequest) => StubReply | Promise<StubReply>): Promise<Stub> {
  const stub = await startStub(handler);
  stubs.push(stub);
  return stub;
}

function providerFor(stub: Stub, timeoutMs = 1000): HttpEvidenceProviderClient {
  return new HttpEvidenceProviderClient({
    settings: async () => ({ baseUrl: stub.url, token: "provider-token" }),
    timeoutMs,
  });
}

function updateProfile(
  sqlite: Sqlite,
  customerId: string,
  values: {
    name?: string | null;
    language?: string | null;
    audience?: string | null;
    market?: string | null;
    services?: string[];
    topics?: string[];
    revision?: number;
  },
): void {
  const current = sqlite
    .prepare("SELECT name, language, audience, market, services_json, topics_json, revision FROM business_profiles WHERE customer_id = ?")
    .get(customerId) as {
    name: string | null;
    language: string | null;
    audience: string | null;
    market: string | null;
    services_json: string | null;
    topics_json: string | null;
    revision: number;
  };
  sqlite
    .prepare(
      `UPDATE business_profiles
          SET name = ?, language = ?, audience = ?, market = ?, services_json = ?, topics_json = ?, revision = ?
        WHERE customer_id = ?`,
    )
    .run(
      values.name === undefined ? current.name : values.name,
      values.language === undefined ? current.language : values.language,
      values.audience === undefined ? current.audience : values.audience,
      values.market === undefined ? current.market : values.market,
      JSON.stringify(values.services ?? JSON.parse(current.services_json ?? "[]")),
      JSON.stringify(values.topics ?? JSON.parse(current.topics_json ?? "[]")),
      values.revision ?? current.revision,
      customerId,
    );
}

function seedResearchTenant(
  sqlite: Sqlite,
  customerId: string,
  profile: {
    market?: string | null;
    audience?: string | null;
    services?: string[];
    topics?: string[];
    language?: string | null;
    name?: string | null;
  } = {},
): void {
  seedTenant(sqlite, customerId, `${customerId}-site`);
  updateProfile(sqlite, customerId, {
    name: profile.name ?? "Fixture Bakery",
    language: profile.language ?? "en",
    audience: profile.audience ?? "People who live nearby",
    market: profile.market === undefined ? "Bristol" : profile.market,
    services: profile.services ?? ["baking"],
    topics: profile.topics ?? ["bread", "seasonal produce"],
  });
}

function researchRow(sqlite: Sqlite, customerId: string, weekKey = WEEK): Record<string, unknown> | undefined {
  return sqlite.prepare("SELECT * FROM market_research WHERE customer_id = ? AND week_key = ?").get(customerId, weekKey) as
    | Record<string, unknown>
    | undefined;
}

describe("weekly market research sweep", () => {
  it("computes the ISO week key from Monday 00:00 UTC", () => {
    expect(currentWeekKey(T0)).toBe("2026-W51");
    expect(currentWeekKey(Date.parse("2026-12-20T23:59:59Z"))).toBe("2026-W51");
    expect(currentWeekKey(Date.parse("2026-12-21T00:00:00Z"))).toBe("2026-W52");
    expect(currentWeekKey(Date.parse("2025-12-29T00:00:00Z"))).toBe("2026-W01");
  });

  it("admits one customer once per customer-week across repeated ticks", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a", { market: "Bristol", topics: ["bread", "seasonal produce"] });
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_week_51", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    const first = await sweepMarketResearch(database, provider, T0);
    expect(first).toMatchObject({ weekKey: "2026-W51", admitted: 1, started: 1, skipped: 0 });
    const second = await sweepMarketResearch(database, provider, T0 + 60_000);
    expect(second).toMatchObject({ admitted: 0, started: 0 });

    const posts = stub.requests.filter((request) => request.method === "POST" && request.pathname === "/v1/research-runs");
    expect(posts).toHaveLength(1);
    const body = posts[0]!.body as ResearchRequestPayload;
    expect(body).toMatchObject({
      schemaVersion: "research-run/1",
      kind: "research_request",
      tenantId: "tenant-a",
      siteId: "platform:tenant-a",
      purpose: "market",
      scope: {
        market: "Bristol",
        city: null,
        neighborhoods: [],
        topics: ["Neutral category"],
        languages: ["en"],
        window: { from: "2026-12-07T09:00:00Z", to: "2026-12-14T09:00:00Z" },
        geography: null,
      },
      context: {
        profileRevision: 3,
        profileHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      },
      budget: { maxSources: 30, maxCostUsd: 1, maxWallSeconds: 900 },
      idempotencyKey: "market:tenant-a:2026-W51",
      requestedBy: { appId: "headless-platform", runId: null, actionId: null },
    });
    expectStrictProviderContext(body);
    // Hash only fields used by the scope projection.
    expect(body.context.profileHash).toBe(
      hashFields({
        language: "en",
        market: "Bristol",
        services: ["baking"],
        topics: ["bread", "seasonal produce"],
      }),
    );
    expect(JSON.stringify(body)).not.toMatch(/Fixture Bakery|People who live nearby|bread|baking|seasonal produce/);
    expect(complete.mock.calls[0]![0].messages[1].content).not.toMatch(/Fixture Bakery|People who live nearby/);
    expect(body.question).toContain("seasonality");
    expect(body.question).toContain("contrary evidence");
    expect(body.question).not.toContain("Prices, supply, demand, regulation");
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      customer_id: "tenant-a",
      week_key: "2026-W51",
      evidence_run_id: "run_week_51",
      status: "requested",
      finished_at: null,
      scope_source: "owner",
    });
    expect(crawlseoMocks.readSiteContext).not.toHaveBeenCalled();
  });

  it("admits at most five customers per tick, oldest-served first", async () => {
    const { database, sqlite } = testDatabase();
    for (let index = 1; index <= 7; index += 1) seedResearchTenant(sqlite, `tenant-${index}`);
    // One customer already served in an earlier week rotates behind the never-served ones.
    sqlite
      .prepare(
        `INSERT INTO market_research
          (customer_id, week_key, evidence_run_id, status, reason, requested_at, checked_at, finished_at)
         VALUES ('tenant-1', '2026-W50', 'run_old', 'completed', NULL, '2026-12-07T09:00:00Z', '2026-12-07T09:20:00Z', '2026-12-07T09:20:00Z')`,
      )
      .run();
    let calls = 0;
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        calls += 1;
        return { status: 202, json: { runId: `run_${calls}`, status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    const first = await sweepMarketResearch(database, provider, T0);
    expect(first.started).toBe(5);
    const current = sqlite
      .prepare("SELECT customer_id FROM market_research WHERE week_key = ? ORDER BY customer_id")
      .all(WEEK) as { customer_id: string }[];
    expect(current.map((row) => row.customer_id)).toEqual([
      "tenant-2",
      "tenant-3",
      "tenant-4",
      "tenant-5",
      "tenant-6",
    ]);

    const second = await sweepMarketResearch(database, provider, T0 + 1000);
    expect(second.started).toBe(2);
    const after = sqlite
      .prepare("SELECT customer_id FROM market_research WHERE week_key = ? ORDER BY customer_id")
      .all(WEEK) as { customer_id: string }[];
    expect(after).toHaveLength(7);
    expect(after.map((row) => row.customer_id)).toContain("tenant-7");
  });

  it("records skipped for a week when there is no profile/site mapping or no topic/service in either source", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "no-profile");
    seedResearchTenant(sqlite, "empty-profile", { market: "Bristol", topics: [], services: [] });
    crawlseoMocks.readSiteContext.mockResolvedValue(crawlerContext({ siteId: "platform:empty-profile" }));
    const stub = await stubFor(() => ({ status: 500, json: {} }));
    const provider = providerFor(stub);

    const result = await sweepMarketResearch(database, provider, T0);
    expect(result).toMatchObject({ admitted: 2, skipped: 2, started: 0 });
    expect(researchRow(sqlite, "no-profile")).toMatchObject({ status: "skipped", reason: "no CrawlSEO project" });
    expect(researchRow(sqlite, "empty-profile")).toMatchObject({
      status: "skipped",
      reason: "no topics in business profile or site context",
    });
    expect(stub.requests).toHaveLength(0);

    const retry = await sweepMarketResearch(database, provider, T0 + 60_000);
    expect(retry.admitted).toBe(0);
    expect(stub.requests).toHaveLength(0);
  });

  it("asks a neutral question from the supplied fields and generic customer wording when audience and market are absent", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "plain", {
      name: "Plain Studio",
      market: null,
      audience: null,
      topics: ["garden design", "planting"],
      services: ["consulting"],
      language: null,
    });
    updateProfile(sqlite, "plain", { audience: null, market: null });
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_plain", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result.started).toBe(1);
    const body = stub.requests.find((request) => request.method === "POST")!.body as ResearchRequestPayload;
    expect(body.question).not.toMatch(/garden design|planting|Plain Studio|consulting/);
    expect(body.question).not.toContain("local customers");
    expect(body.question).not.toContain("Prices, supply, demand, regulation");
    expect(body.scope.market).toBeNull();
  });

  it("does not let no-profile skips without a crawlseo_site mapping consume the admission budget", async () => {
    const { database, sqlite } = testDatabase();
    const insertSkip = sqlite.prepare(
      `INSERT INTO market_research
        (customer_id, week_key, evidence_run_id, status, reason, requested_at, checked_at, finished_at, profile_revision)
       VALUES (?, ?, NULL, 'skipped', 'no business profile', ?, ?, ?, NULL)`,
    );
    for (let index = 1; index <= 6; index += 1) {
      const id = `legacy-no-site-${index}`;
      seedCustomer(sqlite, id);
      insertSkip.run(id, WEEK, "2026-12-14T08:00:00Z", "2026-12-14T08:00:00Z", "2026-12-14T08:00:00Z");
    }
    seedCustomer(sqlite, "legacy-with-site");
    seedCrawlseo(sqlite, "legacy-with-site");
    insertSkip.run(
      "legacy-with-site",
      WEEK,
      "2026-12-14T08:05:00Z",
      "2026-12-14T08:05:00Z",
      "2026-12-14T08:05:00Z",
    );
    crawlseoMocks.readSiteContext.mockResolvedValue(
      crawlerContext({ siteId: "platform:legacy-with", topics: ["plumbing"], language: "en", country: "GB" }),
    );
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_with_site", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result).toMatchObject({ admitted: 1, skipped: 0, started: 1 });
    expect(researchRow(sqlite, "legacy-with-site")).toMatchObject({
      status: "requested",
      reason: null,
      evidence_run_id: "run_with_site",
      scope_source: "crawler_assumed",
    });
    for (let index = 1; index <= 6; index += 1) {
      expect(researchRow(sqlite, `legacy-no-site-${index}`)).toMatchObject({
        status: "skipped",
        reason: "no business profile",
      });
    }
    const posts = stub.requests.filter((request) => request.method === "POST");
    expect(posts).toHaveLength(1);
    expect((posts[0]!.body as ResearchRequestPayload).tenantId).toBe("legacy-with-site");
  });

  it("allows a null market when topics exist and falls back to services for topics", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "topics-only", {
      name: "Fixture Studio",
      market: null,
      topics: ["pricing", "supply"],
      services: ["consulting"],
      language: null,
    });
    seedResearchTenant(sqlite, "services-fallback", {
      name: "Fixture Books",
      market: "Bristol",
      topics: [],
      services: ["Bookkeeping", "Tax Prep", "Bookkeeping"],
    });
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        const body = request.body as ResearchRequestPayload;
        return { status: 202, json: { runId: `run_${body.tenantId}`, status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result.started).toBe(2);
    const bodies = stub.requests.map((request) => request.body as ResearchRequestPayload);
    const topicsOnly = bodies.find((body) => body.tenantId === "topics-only")!;
    expect(topicsOnly.scope.market).toBeNull();
    expect(topicsOnly.scope.topics).toEqual(["Neutral category"]);
    expect(topicsOnly.scope.languages).toEqual(["en"]);
    expect(topicsOnly.question).not.toContain("pricing");
    expect(topicsOnly.question).not.toContain("null");

    const fallback = bodies.find((body) => body.tenantId === "services-fallback")!;
    expect(fallback.scope.market).toBe("Bristol");
    expect(fallback.scope.topics).toEqual(["Neutral category"]);
    expect(complete.mock.calls.map(([request]) => JSON.parse(request.messages[1].content).topics))
      .toEqual(expect.arrayContaining([["pricing", "supply"], ["Bookkeeping", "Tax Prep"]]));
  });

  it("needs only the customer id and the optional CrawlSEO project, never an Editorial tenant", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    seedResearchTenant(sqlite, "tenant-b");
    sqlite.prepare("DELETE FROM bindings WHERE system = 'editorial_tenant'").run();
    sqlite.prepare("DELETE FROM tenant_provisioning WHERE customer_id = 'tenant-b'").run();
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        const body = request.body as ResearchRequestPayload;
        return { status: 202, json: { runId: `run_${body.tenantId}`, status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result).toMatchObject({ admitted: 2, skipped: 0, started: 2 });
    const bodies = stub.requests.map((request) => request.body as ResearchRequestPayload);
    expect(bodies.find((body) => body.tenantId === "tenant-a")).toMatchObject({
      tenantId: "tenant-a",
      siteId: "platform:tenant-a",
      purpose: "market",
    });
    expect(bodies.find((body) => body.tenantId === "tenant-b")).toMatchObject({
      tenantId: "tenant-b",
      siteId: null,
      purpose: "market",
    });
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({ status: "requested", evidence_run_id: "run_tenant-a" });
    expect(researchRow(sqlite, "tenant-b")).toMatchObject({ status: "requested", evidence_run_id: "run_tenant-b" });
  });

  it("skips a week with a clear reason when the CrawlSEO site is ambiguous", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    seedCrawlseo(sqlite, "tenant-a", ["site-one", "site-two"]);
    const stub = await stubFor(() => ({ status: 500, json: {} }));

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result).toMatchObject({ admitted: 1, skipped: 1, started: 0 });
    expect(stub.requests).toHaveLength(0);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "skipped",
      reason: "more than one CrawlSEO site and none for the profile's site",
    });
  });

  it("researches the profile's site when one customer owns two registered sites", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    seedCrawlseo(sqlite, "tenant-a", ["site-one", "site-two"]);
    for (const id of ["site-one", "site-two"]) {
      sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, 'tenant-a', 'https://fixture.invalid', 'ready')").run(id);
    }
    sqlite.prepare("UPDATE business_profiles SET site_id = 'site-one' WHERE customer_id = 'tenant-a'").run();
    const stub = await stubFor((request) =>
      request.method === "POST" ? { status: 202, json: { runId: "run_two_sites", status: "queued" } } : { status: 501, json: {} },
    );

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result).toMatchObject({ admitted: 1, started: 1, skipped: 0 });
    const post = stub.requests.find((request) => request.method === "POST");
    expect((post!.body as ResearchRequestPayload).siteId).toBe("platform:tenant-a:site-one");
  });

  it("re-checks a skipped row once the profile changes, using the same customer-week key", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a", { market: "Bristol", topics: [], services: [] });
    crawlseoMocks.readSiteContext.mockResolvedValue(crawlerContext());
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_after_settings", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    const first = await sweepMarketResearch(database, provider, T0);
    expect(first).toMatchObject({ admitted: 1, skipped: 1, started: 0 });
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "skipped",
      reason: "no topics in business profile or site context",
    });

    const unchanged = await sweepMarketResearch(database, provider, T0 + 60_000);
    expect(unchanged).toMatchObject({ admitted: 0, skipped: 0, started: 0 });
    expect(stub.requests).toHaveLength(0);

    updateProfile(sqlite, "tenant-a", { topics: ["bread"], services: ["baking"] });
    sqlite
      .prepare("UPDATE business_profiles SET updated_at = ? WHERE customer_id = ?")
      .run("2026-12-14T09:02:00Z", "tenant-a");
    const changed = await sweepMarketResearch(database, provider, T0 + TWO_MINUTES);
    expect(changed).toMatchObject({ admitted: 1, skipped: 0, started: 1 });
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "requested",
      evidence_run_id: "run_after_settings",
    });
    const posts = stub.requests.filter((request) => request.method === "POST");
    expect(posts).toHaveLength(1);
    expect((posts[0]!.body as ResearchRequestPayload).idempotencyKey).toBe("market:tenant-a:2026-W51");
  });

  it("re-checks a skipped row when only the profile revision changed", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a", { market: "Bristol", topics: [], services: [] });
    crawlseoMocks.readSiteContext.mockResolvedValue(crawlerContext());
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_revision", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    await sweepMarketResearch(database, provider, T0);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({ status: "skipped" });
    updateProfile(sqlite, "tenant-a", { topics: ["bread"] });
    sqlite.prepare("UPDATE business_profiles SET revision = revision + 1 WHERE customer_id = ?").run("tenant-a");
    const changed = await sweepMarketResearch(database, provider, T0 + TWO_MINUTES);
    expect(changed).toMatchObject({ admitted: 1, skipped: 0, started: 1 });
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "requested",
      evidence_run_id: "run_revision",
    });
  });

  it("re-checks a no-profile skip when the profile is created later", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "late-profile");
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_late", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    const first = await sweepMarketResearch(database, provider, T0);
    expect(first).toMatchObject({ admitted: 1, skipped: 1, started: 0 });
    expect(researchRow(sqlite, "late-profile")).toMatchObject({
      status: "skipped",
      reason: "no CrawlSEO project",
    });
    const unchanged = await sweepMarketResearch(database, provider, T0 + 60_000);
    expect(unchanged).toMatchObject({ admitted: 0, started: 0 });

    seedProfile(sqlite, "late-profile", "ready", 1);
    updateProfile(sqlite, "late-profile", {
      market: "Bristol",
      topics: ["bread"],
      services: ["baking"],
      audience: "People who live nearby",
    });
    sqlite
      .prepare("UPDATE business_profiles SET created_at = ?, updated_at = ? WHERE customer_id = ?")
      .run("2026-12-14T09:02:00Z", "2026-12-14T09:02:00Z", "late-profile");
    const created = await sweepMarketResearch(database, provider, T0 + TWO_MINUTES);
    expect(created).toMatchObject({ admitted: 1, skipped: 0, started: 1 });
    expect(researchRow(sqlite, "late-profile")).toMatchObject({
      status: "requested",
      evidence_run_id: "run_late",
    });
  });

  it("uses the site's CrawlSEO context when the owner profile is absent, as unconfirmed scope", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "crawler-only");
    seedCrawlseo(sqlite, "crawler-only");
    crawlseoMocks.readSiteContext.mockResolvedValue(
      crawlerContext({
        siteId: "platform:crawler-only",
        language: "fr",
        country: "FR",
        topics: ["heat pumps", "HVAC"],
        services: ["Installation", "Repair"],
      }),
    );
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_crawler", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result).toMatchObject({ admitted: 1, skipped: 0, started: 1 });
    expect(crawlseoMocks.readSiteContext).toHaveBeenCalledWith("platform:crawler-only");
    const body = stub.requests.find((request) => request.method === "POST")!.body as ResearchRequestPayload;
    expect(body.scope).toMatchObject({
      market: "FR",
      topics: ["Neutral category"],
      languages: ["fr"],
    });
    expectStrictProviderContext(body);
    expect(researchRow(sqlite, "crawler-only")).toMatchObject({
      status: "requested",
      reason: null,
      evidence_run_id: "run_crawler",
      scope_source: "crawler_assumed",
    });
    const profiles = sqlite.prepare("SELECT COUNT(*) AS count FROM business_profiles WHERE customer_id = ?").get("crawler-only") as {
      count: number;
    };
    expect(profiles.count).toBe(0);
  });

  it("falls back to crawler-extracted services when the owner profile has no topics/services", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "empty-owner", { market: "Bristol", topics: [], services: [] });
    crawlseoMocks.readSiteContext.mockResolvedValue(
      crawlerContext({
        siteId: "platform:empty-owner",
        language: "es",
        country: "ES",
        topics: [],
        services: ["Roofing", "Gutters", "Roofing"],
      }),
    );
    const before = sqlite
      .prepare("SELECT topics_json, services_json, updated_at, revision FROM business_profiles WHERE customer_id = ?")
      .get("empty-owner") as Record<string, unknown>;
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_owner_services", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result).toMatchObject({ admitted: 1, skipped: 0, started: 1 });
    const body = stub.requests.find((request) => request.method === "POST")!.body as ResearchRequestPayload;
    expect(body.scope.topics).toEqual(["Neutral category"]);
    expect(JSON.parse(complete.mock.calls[0]![0].messages[1].content).topics).toEqual(["Roofing", "Gutters"]);
    expect(body.scope.languages).toEqual(["es"]);
    expectStrictProviderContext(body);
    expect(researchRow(sqlite, "empty-owner")).toMatchObject({
      status: "requested",
      scope_source: "crawler_assumed",
    });
    const after = sqlite
      .prepare("SELECT topics_json, services_json, updated_at, revision FROM business_profiles WHERE customer_id = ?")
      .get("empty-owner") as Record<string, unknown>;
    expect(after).toEqual(before);
  });

  it("skips with a clear reason when the site context also has no topics or services", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "no-topics");
    seedCrawlseo(sqlite, "no-topics");
    crawlseoMocks.readSiteContext.mockResolvedValue(crawlerContext({ siteId: "platform:no-topics", topics: null, services: null }));
    const stub = await stubFor(() => ({ status: 500, json: {} }));

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result).toMatchObject({ admitted: 1, skipped: 1, started: 0 });
    expect(researchRow(sqlite, "no-topics")).toMatchObject({
      status: "skipped",
      reason: "no topics in business profile or site context",
      scope_source: null,
    });
    expect(stub.requests).toHaveLength(0);
  });

  it("treats a CrawlSEO read failure as a transient skip and re-admits on the next tick", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "flaky-context");
    seedCrawlseo(sqlite, "flaky-context");
    crawlseoMocks.readSiteContext
      .mockRejectedValueOnce(new Error("CrawlSEO did not answer"))
      .mockResolvedValue(
        crawlerContext({
          siteId: "platform:flaky-context",
          topics: ["solar"],
          language: "de",
          country: "DE",
        }),
      );
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_flaky", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    const first = await sweepMarketResearch(database, provider, T0);
    expect(first).toMatchObject({ admitted: 1, skipped: 1, started: 0 });
    expect(researchRow(sqlite, "flaky-context")).toMatchObject({
      status: "skipped",
      reason: "site context unavailable",
    });

    const retry = await sweepMarketResearch(database, provider, T0 + 60_000);
    expect(retry).toMatchObject({ admitted: 1, skipped: 0, started: 1 });
    expect(researchRow(sqlite, "flaky-context")).toMatchObject({
      status: "requested",
      reason: null,
      evidence_run_id: "run_flaky",
      scope_source: "crawler_assumed",
    });
    const posts = stub.requests.filter((request) => request.method === "POST");
    expect(posts).toHaveLength(1);
    expect((posts[0]!.body as ResearchRequestPayload).idempotencyKey).toBe("market:flaky-context:2026-W51");
  });

  it("re-admits a previously skipped 'no business profile' row when site context has topics", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "legacy-skip");
    seedCrawlseo(sqlite, "legacy-skip");
    sqlite
      .prepare(
        `INSERT INTO market_research
          (customer_id, week_key, evidence_run_id, status, reason, requested_at, checked_at, finished_at, profile_revision)
         VALUES ('legacy-skip', ?, NULL, 'skipped', 'no business profile', ?, ?, ?, NULL)`,
      )
      .run(WEEK, "2026-12-14T08:00:00Z", "2026-12-14T08:00:00Z", "2026-12-14T08:00:00Z");
    crawlseoMocks.readSiteContext.mockResolvedValue(
      crawlerContext({ siteId: "platform:legacy-skip", topics: ["plumbing"], language: "en", country: "GB" }),
    );
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_legacy", status: "queued" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await sweepMarketResearch(database, providerFor(stub), T0);
    expect(result).toMatchObject({ admitted: 1, skipped: 0, started: 1 });
    expect(researchRow(sqlite, "legacy-skip")).toMatchObject({
      status: "requested",
      reason: null,
      evidence_run_id: "run_legacy",
      scope_source: "crawler_assumed",
    });
    const body = stub.requests.find((request) => request.method === "POST")!.body as ResearchRequestPayload;
    expect(body.scope.topics).toEqual(["Neutral category"]);
    expectStrictProviderContext(body);
    expect(body.idempotencyKey).toBe("market:legacy-skip:2026-W51");
  });

  it("does not send raw labels or unsupported geography when neutral scope fails; retries on a later tick", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    const stub = await stubFor(() => ({ status: 202, json: { runId: "recovered", status: "queued" } }));
    const provider = providerFor(stub);
    complete.mockResolvedValueOnce({ message: { content: '{"categories":["Food"],"geography":"Madrid"}' } });
    expect(await sweepMarketResearch(database, provider, T0)).toMatchObject({ skipped: 1, started: 0 });
    expect(await sweepMarketResearch(database, provider, T0 + TWO_MINUTES)).toMatchObject({ admitted: 0 });
    expect(stub.requests).toHaveLength(0);
    expect(await sweepMarketResearch(database, provider, T0 + TWO_HOURS)).toMatchObject({ started: 1 });
    const row = researchRow(sqlite, "tenant-a");
    expect(JSON.parse(String(row?.request_json))).toEqual(stub.requests[0]!.body);
    expect(JSON.parse(String(row?.scope_receipt_json))).toMatchObject({ provider: "OPENCODE", usage: null });
  });

  it("replays the exact lost request even after a profile change without re-running the model", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    let posts = 0;
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        posts += 1;
        if (posts === 1) {
          return { status: 202, json: { runId: "run_first", status: "queued" }, delayMs: 300 };
        }
        return { status: 200, json: { runId: "run_replayed", status: "running" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub, 40);

    const first = await sweepMarketResearch(database, provider, T0);
    expect(first.startFailed).toBe(1);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "requested",
      evidence_run_id: null,
    });

    updateProfile(sqlite, "tenant-a", { topics: ["unrelated"], revision: 9, market: "Berlin" });
    const second = await sweepMarketResearch(database, provider, T0 + TWO_MINUTES);
    expect(second.replayed).toBe(1);
    const posted = stub.requests.filter((request) => request.method === "POST" && request.pathname === "/v1/research-runs");
    expect(posted).toHaveLength(2);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(posted[1]!.body).toEqual(posted[0]!.body);
    const keys = posted.map((request) => (request.body as ResearchRequestPayload).idempotencyKey);
    expect(keys).toEqual(["market:tenant-a:2026-W51", "market:tenant-a:2026-W51"]);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "running",
      evidence_run_id: "run_replayed",
    });
  });

  it("marks the week failed and does not start again after a non-retryable provider refusal", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    const refusal = {
      schemaVersion: "error/1",
      error: {
        code: "IDEMPOTENCY_CONFLICT",
        message: "idempotency key already used for a different request",
        retryable: false,
      },
    };
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 409, json: refusal };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    const first = await sweepMarketResearch(database, provider, T0);
    expect(first).toMatchObject({ started: 0, startFailed: 1, failed: 1 });
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "failed",
      reason: "IDEMPOTENCY_CONFLICT: idempotency key already used for a different request",
      finished_at: "2026-12-14T09:00:00Z",
    });

    const second = await sweepMarketResearch(database, provider, T0 + TWO_MINUTES);
    expect(second).toMatchObject({ admitted: 0, started: 0, startFailed: 0, replayed: 0, failed: 0 });
    expect(
      stub.requests.filter((request) => request.method === "POST" && request.pathname === "/v1/research-runs"),
    ).toHaveLength(1);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "failed",
      reason: "IDEMPOTENCY_CONFLICT: idempotency key already used for a different request",
      finished_at: "2026-12-14T09:00:00Z",
    });
  });

  it("retries a market-research start failure coded evidence_unavailable", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    let starts = 0;
    const provider = {
      startResearch: async () => {
        starts += 1;
        return starts === 1
          ? { state: "failed" as const, code: "evidence_unavailable", detail: "temporary outage" }
          : { state: "ok" as const, runId: "retry_run", status: "queued" };
      },
      readResearch: async () => ({ state: "failed" as const, code: "unused", detail: "unused" }),
    };
    const first = await sweepMarketResearch(database, provider, T0);
    expect(first.startFailed).toBe(1);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({ status: "requested", evidence_run_id: null });
    const retry = await sweepMarketResearch(database, provider, T0 + TWO_MINUTES);
    expect(retry.replayed).toBe(1);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({ status: "requested", evidence_run_id: "retry_run" });
    expect(starts).toBe(2);
  });

  it("polls an active run to completed and stores the provider finish time", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_1", status: "queued" } };
      }
      if (request.method === "GET" && request.pathname === "/v1/research-runs/run_1") {
        expect(request.query.get("tenantId")).toBe("tenant-a");
        return {
          status: 200,
          json: {
            schemaVersion: "research-run/1",
            kind: "research_result",
            runId: "run_1",
            status: "completed",
            finishedAt: "2026-12-14T09:20:00Z",
            error: null,
          },
        };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    await sweepMarketResearch(database, provider, T0);
    // A tick one minute later is too soon to poll.
    const early = await sweepMarketResearch(database, provider, T0 + 60_000);
    expect(early.polled).toBe(0);
    expect(stub.requests.filter((request) => request.method === "GET")).toHaveLength(0);

    const result = await sweepMarketResearch(database, provider, T0 + TWO_MINUTES);
    expect(result.polled).toBe(1);
    expect(result.completed).toBe(1);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "completed",
      evidence_run_id: "run_1",
      finished_at: "2026-12-14T09:20:00Z",
      checked_at: "2026-12-14T09:02:00Z",
    });
  });

  it("gives up as failed after two hours", async () => {
    const { database, sqlite } = testDatabase();
    seedResearchTenant(sqlite, "tenant-a");
    const stub = await stubFor((request) => {
      if (request.method === "POST" && request.pathname === "/v1/research-runs") {
        return { status: 202, json: { runId: "run_slow", status: "running" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    const provider = providerFor(stub);

    await sweepMarketResearch(database, provider, T0);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({ status: "running" });

    const result = await sweepMarketResearch(database, provider, T0 + TWO_HOURS);
    expect(result.failed).toBe(1);
    expect(researchRow(sqlite, "tenant-a")).toMatchObject({
      status: "failed",
      reason: "timed out after 2 hours",
      finished_at: "2026-12-14T11:00:00Z",
    });
    expect(stub.requests.filter((request) => request.method === "GET")).toHaveLength(0);
  });
});

describe("content jobs pin the newest finished market run", () => {
  const MANIFEST_HASH = "sha256:2f83cc8d";
  const OWNER: OwnerContentContext = {
    revision: 3,
    name: "Fixture Bakery",
    market: "Bristol",
    audience: "People who live nearby",
    topics: ["bread"],
    services: ["baking"],
    language: "en",
    brief: "A small neighbourhood bakery.",
    facts: ["Open Tuesday to Sunday"],
  };
  const MAPPING: ContentJobMapping = {
    tenantId: "tenant-a",
    editorialTenant: "fixture-editorial",
    siteId: "platform:fixture",
    projectId: "fixture-site-project",
    destinationSiteId: "fixture-site",
    domain: null,
  };

  function composeInput() {
    return {
      jobId: "job-1",
      runId: "run-job-1",
      customerId: "tenant-a",
      definitionRevision: 1,
      occurrenceKey: "manual:request-1",
      destinationRef: "fixture-site",
      contentKind: "article" as ContentKind,
      subject: "The winter menu",
      instruction: "Write about the winter menu",
      locales: ["en"],
      contextRevision: 3,
      mapping: MAPPING,
    };
  }

  function manifestDocument() {
    return {
      schemaVersion: "manifest/1",
      id: "m_1",
      hash: MANIFEST_HASH,
      tenantId: "tenant-a",
      siteId: "platform:fixture",
      purpose: "article",
      passages: [
        {
          passageId: "p_1",
          sourceId: "src_1",
          kind: "crawl",
          url: "https://fixture.invalid/1",
          title: "The winter menu",
          publisher: "Fixture",
          publishedAt: null,
          fetchedAt: "2026-12-01T00:00:00Z",
          contentHash: "sha256:p1",
          language: "en",
          quote: "Soup is on the winter menu.",
          internalUseOnly: false,
        },
      ],
      gaps: [],
    };
  }

  function composeClient(stub: Stub): HttpEvidenceProviderClient {
    return new HttpEvidenceProviderClient({
      settings: async () => ({ baseUrl: stub.url, token: "provider-token" }),
      ownerContext: async () => ({ state: "ok", context: OWNER }),
      timeoutMs: 1000,
    });
  }

  it("unions the purpose list with the newest fresh market run and names both in the manifest", async () => {
    const recent = new Date(Date.now() - 60_000).toISOString();
    const stub = await stubFor((request) => {
      if (request.method === "GET" && request.pathname === "/v1/research-runs") {
        if (request.query.get("purpose") === "market") {
          return {
            status: 200,
            json: { schemaVersion: "research-runs/1", items: [{ runId: "run_market", finishedAt: recent }] },
          };
        }
        return {
          status: 200,
          json: { schemaVersion: "research-runs/1", items: [{ runId: "run_article", finishedAt: recent }] },
        };
      }
      if (request.method === "POST" && request.pathname === "/v1/manifests") {
        return { status: 201, json: { id: "m_1", hash: MANIFEST_HASH } };
      }
      if (request.method === "GET" && request.pathname.startsWith("/v1/manifests/")) {
        return { status: 200, json: manifestDocument() };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await composeClient(stub).compose(composeInput());
    expect(result.state).toBe("ok");
    const lists = stub.requests.filter((request) => request.pathname === "/v1/research-runs");
    expect(lists.map((request) => request.query.get("purpose"))).toEqual(["article", "market"]);
    const marketList = lists.find((request) => request.query.get("purpose") === "market")!;
    expect(marketList.query.get("limit")).toBe("1");
    expect(marketList.query.get("siteId")).toBe("platform:fixture");
    const body = stub.requests.find((request) => request.method === "POST")!.body as { researchRunIds?: string[] };
    expect(body.researchRunIds).toEqual(["run_article", "run_market"]);
  });

  it("still composes when the newest market run is older than eight days, leaving the gap to the provider", async () => {
    const stale = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000).toISOString();
    const stub = await stubFor((request) => {
      if (request.method === "GET" && request.pathname === "/v1/research-runs") {
        if (request.query.get("purpose") === "market") {
          return {
            status: 200,
            json: { schemaVersion: "research-runs/1", items: [{ runId: "run_stale_market", finishedAt: stale }] },
          };
        }
        return { status: 200, json: { schemaVersion: "research-runs/1", items: [] } };
      }
      if (request.method === "POST" && request.pathname === "/v1/manifests") {
        return { status: 201, json: { id: "m_1", hash: MANIFEST_HASH } };
      }
      if (request.method === "GET" && request.pathname.startsWith("/v1/manifests/")) {
        return {
          status: 200,
          json: {
            ...manifestDocument(),
            gaps: [{ field: "research_unavailable", why: "no market research was supplied" }],
          },
        };
      }
      return { status: 501, json: { error: "not implemented" } };
    });

    const result = await composeClient(stub).compose(composeInput());
    expect(result.state).toBe("ok");
    if (result.state !== "ok") return;
    expect(result.manifest.gaps).toContainEqual({ field: "research_unavailable", why: "no market research was supplied" });
    const body = stub.requests.find((request) => request.method === "POST")!.body as { researchRunIds?: string[] };
    expect(body.researchRunIds).toBeUndefined();
  });
});

describe("jobs page market research line", () => {
  it("renders finished, running, skipped, failed and not-yet-run states in one plain line", () => {
    const base = {
      customerId: "tenant-a",
      weekKey: WEEK,
      evidenceRunId: "run_1",
      status: "completed" as const,
      reason: null,
      requestedAt: "2026-12-14T09:00:00Z",
      checkedAt: "2026-12-14T09:20:00Z",
      finishedAt: "2026-12-14T09:20:00Z",
      scopeSource: null,
    };
    expect(marketResearchLine({ ...base, status: "completed" }, T0)).toBe("finished 2026-12-14 09:20Z");
    expect(marketResearchLine({ ...base, status: "completed_with_gaps" }, T0)).toBe("finished 2026-12-14 09:20Z");
    expect(
      marketResearchLine({ ...base, status: "running", finishedAt: null }, T0),
    ).toBe("running since 2026-12-14 09:00Z");
    expect(
      marketResearchLine({ ...base, status: "skipped", reason: "no business profile", finishedAt: "2026-12-14T09:00:00Z" }, T0),
    ).toBe("skipped: no business profile");
    expect(
      marketResearchLine({ ...base, status: "failed", reason: "timed out after 2 hours" }, T0),
    ).toBe("failed: timed out after 2 hours");
    expect(marketResearchLine(null, T0)).toBe("not yet run this week");
    expect(marketResearchLine({ ...base, weekKey: "2026-W50" }, T0)).toBe("not yet run this week");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setting: vi.fn(),
  database: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ setting: mocks.setting }));
vi.mock("@/lib/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/db")>()), db: mocks.database }));

import { GET } from "@/app/api/internal/platform/sites/[siteId]/market-research/route";
import type { TestD1 } from "./fixtures/fake-d1";
import { seedBinding, seedCrawlseo, seedCustomer, seedProfile, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

const TOKEN = "platform-internal-token";
const PROVIDER_TOKEN = "provider-secret-token";
const CUSTOMER = "customer-1";
// CrawlSEO names the site by the platform's ref; an account with one project and no site
// registered by id is reached at project level.
const SITE = `platform:${CUSTOMER}`;
const RUN = "run_market_1";

const DAY_MS = 24 * 60 * 60 * 1000;
const stubs: Stub[] = [];
let database: TestD1;
let sqlite: ReturnType<typeof testDatabase>["sqlite"];

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  seedCustomer(sqlite, CUSTOMER);
  seedBinding(sqlite, CUSTOMER, "crawlseo_site", SITE);
  mocks.database.mockResolvedValue(database);
  mocks.setting.mockImplementation(async (name: string) => {
    if (name === "PLATFORM_INTERNAL_TOKEN") return TOKEN;
    if (name === "EVIDENCE_PROVIDER_TOKEN") return PROVIDER_TOKEN;
    return undefined;
  });
});

afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
  vi.clearAllMocks();
});

async function provider(handler: Parameters<typeof startStub>[0]): Promise<Stub> {
  const stub = await startStub(handler);
  stubs.push(stub);
  mocks.setting.mockImplementation(async (name: string) => {
    if (name === "PLATFORM_INTERNAL_TOKEN") return TOKEN;
    if (name === "EVIDENCE_PROVIDER_URL") return stub.url;
    if (name === "EVIDENCE_PROVIDER_TOKEN") return PROVIDER_TOKEN;
    return undefined;
  });
  return stub;
}

function seedRow(options: {
  route?: string;
  status?: "completed" | "completed_with_gaps" | "failed" | "running";
  finishedAt?: string | null;
  runId?: string | null;
  weekKey?: string;
  customerId?: string;
} = {}) {
  const finishedAt = options.finishedAt === undefined ? new Date(Date.now() - 60_000).toISOString() : options.finishedAt;
  const runId = options.runId === undefined ? RUN : options.runId;
  sqlite
    .prepare(
      `INSERT INTO market_research
        (customer_id, week_key, evidence_run_id, status, reason, requested_at, checked_at, finished_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
    )
    .run(
      options.customerId ?? CUSTOMER,
      options.weekKey ?? "2026-W51",
      runId,
      options.status ?? "completed",
      "2026-12-14T09:00:00.000Z",
      "2026-12-14T09:05:00.000Z",
      finishedAt,
    );
}

function finishedAtForRow(): string {
  const row = sqlite
    .prepare("SELECT finished_at FROM market_research WHERE customer_id = ? AND evidence_run_id = ?")
    .get(CUSTOMER, RUN) as { finished_at: string };
  return row.finished_at;
}

function document(overrides: Record<string, unknown> = {}) {
  const finishedAt = overrides.finishedAt ?? finishedAtForRow();
  return {
    schemaVersion: "research-run/1",
    kind: "research_result",
    runId: RUN,
    tenantId: CUSTOMER,
    siteId: SITE,
    purpose: "market",
    question: "What changed this week in Bristol?",
    status: "completed",
    startedAt: "2026-12-14T09:00:00Z",
    finishedAt,
    providers: [{ name: "deepseek", version: "v1", calls: 3, model: "deepseek-flash" }],
    sources: [
      {
        sourceId: "src_1",
        kind: "search",
        url: "https://news.example/a",
        title: "A source",
        publisher: "News",
        publishedAt: "2026-12-01T00:00:00Z",
        fetchedAt: "2026-12-14T09:01:00Z",
        contentHash: `sha256:${"a".repeat(64)}`,
        language: "en",
        query: "bread",
        excerpt: "An excerpt.",
        sourceType: "News",
        sourceQuality: "secondary",
        internalOnly: "should not leave the provider",
      },
      {
        sourceId: "src_2",
        kind: "search",
        url: "http://legacy.example/b",
        title: null,
        publisher: null,
        publishedAt: null,
        fetchedAt: "2026-12-14T09:02:00Z",
        contentHash: `sha256:${"b".repeat(64)}`,
        language: null,
        query: null,
        excerpt: "",
      },
    ],
    findings: [
      { findingId: "find:1", statement: "A statement.", sourceIds: ["src_1", "src_2"], observedAt: "2026-12-14T09:03:00Z" },
    ],
    gaps: [],
    coverage: { queries: 1, sourcesConsidered: 2, sourcesKept: 2, truncated: false },
    cost: { costUsd: 0.01, providerCalls: 3, wallSeconds: 10 },
    error: null,
    ...overrides,
  };
}

function request(token: string | null = TOKEN, site: string = SITE, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extraHeaders };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(`https://platform.test/api/internal/platform/sites/${encodeURIComponent(site)}/market-research`, {
    headers,
  });
}

const call = (req: Request, site: string = SITE) => GET(req, { params: Promise.resolve({ siteId: site }) });

describe("GET /api/internal/platform/sites/:siteId/market-research", () => {
  it("requires the app bearer and reads no user cookie", async () => {
    const noBearer = await call(request(null));
    expect(noBearer.status).toBe(401);
    const wrong = await call(request("not-the-token"));
    expect(wrong.status).toBe(403);
    expect(mocks.database).not.toHaveBeenCalled();
    expect(noBearer.headers.get("cache-control")).toContain("no-store");
    expect(wrong.headers.get("cache-control")).toContain("no-store");
  });

  it("returns 404 for an absent or reverse-ambiguous site mapping without calling the provider", async () => {
    const stub = await provider(() => ({ status: 200, json: document() }));
    expect((await call(request(TOKEN, "missing-site"), "missing-site")).status).toBe(404);

    // The same customer has two registered sites and no profile naming one: the project-level
    // ref is no longer a unique site.
    seedCrawlseo(sqlite, CUSTOMER, ["site-a", "site-b"]);
    seedRow({ finishedAt: new Date(Date.now() - 60_000).toISOString() });
    expect((await call(request())).status).toBe(404);
    expect(stub.requests).toHaveLength(0);
  });

  it("answers for the profile's site when one customer owns two registered sites", async () => {
    // Two registered sites; the owner's profile belongs to the first.
    seedCrawlseo(sqlite, CUSTOMER, ["site-one", "site-two"]);
    const one = `platform:${CUSTOMER}:site-one`;
    const two = `platform:${CUSTOMER}:site-two`;
    for (const id of ["site-one", "site-two"]) {
      sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, 'https://fixture.invalid', 'ready')").run(id, CUSTOMER);
    }
    seedProfile(sqlite, CUSTOMER);
    sqlite.prepare("UPDATE business_profiles SET site_id = 'site-one' WHERE customer_id = ?").run(CUSTOMER);
    const finishedAt = new Date(Date.now() - 60_000).toISOString();
    seedRow({ finishedAt });
    const stub = await provider(() => ({ status: 200, json: document({ finishedAt, siteId: one }) }));
    expect((await call(request(TOKEN, one), one)).status).toBe(200);
    expect((await call(request(TOKEN, two), two)).status).toBe(404);
    expect((await call(request())).status).toBe(404);
    expect(stub.requests).toHaveLength(1);
  });

  it("returns 404 when there is no fresh completed row, including stale and unfinished rows", async () => {
    const stub = await provider(() => ({ status: 200, json: document() }));
    seedRow({ weekKey: "2026-W48", finishedAt: new Date(Date.now() - 9 * DAY_MS).toISOString() });
    seedRow({ weekKey: "2026-W49", status: "failed", finishedAt: new Date(Date.now() - 2 * DAY_MS).toISOString() });
    seedRow({ weekKey: "2026-W50", status: "running", finishedAt: null });
    const response = await call(request());
    expect(response.status).toBe(404);
    expect(stub.requests).toHaveLength(0);
  });

  it("chooses the newest fresh finished row and returns only bounded original sources and findings", async () => {
    const older = new Date(Date.now() - 3 * DAY_MS).toISOString();
    const newer = new Date(Date.now() - 2 * DAY_MS).toISOString();
    seedRow({ weekKey: "2026-W50", status: "completed", runId: "run_older", finishedAt: older });
    seedRow({ weekKey: "2026-W51", status: "completed", runId: RUN, finishedAt: newer });
    const stub = await provider((req) => {
      expect(req.method).toBe("GET");
      expect(req.pathname).toBe(`/v1/research-runs/${RUN}`);
      expect(req.query.get("tenantId")).toBe(CUSTOMER);
      expect(req.headers.authorization).toBe(`Bearer ${PROVIDER_TOKEN}`);
      return { status: 200, json: document({ finishedAt: newer, status: "completed" }) };
    });

    const response = await call(request(TOKEN, SITE, { cookie: "session=not-used" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = await response.json();
    expect(body).toEqual({
      siteId: SITE,
      runId: RUN,
      finishedAt: newer,
      status: "completed",
      sources: [
        {
          sourceId: "src_1",
          url: "https://news.example/a",
          title: "A source",
          excerpt: "An excerpt.",
          publishedAt: "2026-12-01T00:00:00Z",
          contentHash: `sha256:${"a".repeat(64)}`,
        },
        {
          sourceId: "src_2",
          url: "http://legacy.example/b",
          title: null,
          excerpt: "",
          publishedAt: null,
          contentHash: `sha256:${"b".repeat(64)}`,
        },
      ],
      findings: [{ findingId: "find:1", statement: "A statement.", sourceIds: ["src_1", "src_2"] }],
    });
    expect(JSON.stringify(body)).not.toContain(PROVIDER_TOKEN);
    // The site ref CrawlSEO asked with names the customer; nothing else in the answer does.
    expect(JSON.stringify({ ...body, siteId: undefined })).not.toContain(CUSTOMER);
    expect(JSON.stringify(body)).not.toContain("should not leave the provider");
    expect(stub.requests.some((req) => req.method === "POST")).toBe(false);
  });

  it("isolates another customer's site binding and fresh market run", async () => {
    seedCustomer(sqlite, "customer-2");
    seedBinding(sqlite, "customer-2", "crawlseo_site", "site-crawl-2");
    seedRow({
      customerId: "customer-2",
      weekKey: "2026-W51",
      runId: "run_customer_2",
      finishedAt: new Date(Date.now() - 30_000).toISOString(),
    });
    const stub = await provider(() => ({ status: 200, json: document() }));

    // No row exists for customer-1, so the other customer's fresh row must not be used.
    expect((await call(request())).status).toBe(404);
    expect(stub.requests).toHaveLength(0);

    seedRow({ finishedAt: new Date(Date.now() - 60_000).toISOString() });
    expect((await call(request())).status).toBe(200);
    expect(stub.requests.at(-1)?.pathname).toBe(`/v1/research-runs/${RUN}`);
    expect(stub.requests.at(-1)?.query.get("tenantId")).toBe(CUSTOMER);
  });

  it("accepts completed_with_gaps when the ledger and document agree", async () => {
    seedRow({ status: "completed_with_gaps" });
    await provider(() => ({ status: 200, json: document({ status: "completed_with_gaps" }) }));
    const response = await call(request());
    expect(response.status).toBe(200);
    expect((await response.json()).status).toBe("completed_with_gaps");
  });

  it.each([
    ["runId", { runId: "run_other" }],
    ["tenantId", { tenantId: "customer-other" }],
    ["siteId", { siteId: "site-other" }],
    ["purpose", { purpose: "article" }],
    ["status", { status: "completed_with_gaps" }],
    ["finishedAt", { finishedAt: "2026-12-14T09:00:00Z" }],
  ])("returns 502 when the provider document's exact %s disagrees with the ledger", async (_field, override) => {
    seedRow();
    await provider(() => ({ status: 200, json: document(override) }));
    const response = await call(request());
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(PROVIDER_TOKEN);
  });

  it.each([
    ["provider 404", { status: 404, json: { error: "missing" } }],
    ["provider 202", { status: 202, json: { runId: RUN, status: "running", error: null } }],
    ["provider 500", { status: 500, json: { error: "boom" } }],
    ["provider 401", { status: 401, json: { error: "bad provider token" } }],
    ["non-document JSON", { status: 200, json: [] }],
  ])("returns 502 for a fetch failure (%s)", async (_label, reply) => {
    seedRow();
    await provider(() => reply as StubReply);
    const response = await call(request());
    expect(response.status).toBe(502);
  });

  it("returns 502 when provider settings are absent and makes no request", async () => {
    seedRow();
    mocks.setting.mockImplementation(async (name: string) => (name === "PLATFORM_INTERNAL_TOKEN" ? TOKEN : undefined));
    const response = await call(request());
    expect(response.status).toBe(502);
  });

  it("returns 502 for unsafe source URLs, malformed fields, and findings citing unknown sources", async () => {
    seedRow();
    const cases = [
      document({ sources: [{ ...document().sources[0], url: "javascript:alert(1)" }] }),
      document({ sources: [{ ...document().sources[0], contentHash: "sha256:bad" }] }),
      document({ sources: [{ ...document().sources[0], title: "x".repeat(501) }] }),
      document({ findings: [{ findingId: "find:1", statement: "A statement.", sourceIds: ["src_missing"] }] }),
      document({ sources: [], findings: [{ findingId: "find:1", statement: "A statement.", sourceIds: ["src_1"] }] }),
    ];
    for (const bad of cases) {
      const stub = await provider(() => ({ status: 200, json: bad }));
      const response = await call(request());
      expect(response.status).toBe(502);
      expect(stub.requests.some((req) => req.method === "POST")).toBe(false);
    }
  });
});

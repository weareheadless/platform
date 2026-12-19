import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setting: vi.fn(),
  database: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ setting: mocks.setting }));
vi.mock("@/lib/db", () => ({
  db: mocks.database,
  nowIso: () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
}));

import { GET, OPTIONS } from "@/app/api/public/portfolio/route";
import { buildPortfolio, declarationsFromEntries, domainKey, type PortfolioDeclaration } from "@/lib/public-portfolio";
import fixture from "./fixtures/public-portfolio-legacy.json";
import type { TestD1 } from "./fixtures/fake-d1";
import { testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

const TOKEN = "platform-internal-token";
const stubs: Stub[] = [];
let database: TestD1;
let sqlite: ReturnType<typeof testDatabase>["sqlite"];

type DeclarationRowInput = {
  key?: string;
  name?: string;
  domain?: string;
  url?: string;
  package?: string;
  launched_at?: string | null;
  visible?: boolean;
};

function seedDeclarations(entries: DeclarationRowInput[]): void {
  const insert = sqlite.prepare(
    "INSERT INTO portfolio_sites (key, name, domain, url, package, launched_at, visible, sort_order) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  entries.forEach((entry, index) => {
    const domain = String(entry.domain ?? "");
    insert.run(
      entry.key ?? domain,
      entry.name ?? domain,
      domain,
      entry.url ?? `https://${domainKey(domain)}`,
      entry.package ?? "",
      entry.launched_at ?? null,
      entry.visible === true ? 1 : 0,
      index,
    );
  });
}

async function useStub(handler: Parameters<typeof startStub>[0]): Promise<Stub> {
  const stub = await startStub(handler);
  stubs.push(stub);
  mocks.setting.mockImplementation(async (name: string) => {
    if (name === "CRAWLSEO_URL") return `${stub.url}/crawlseo`;
    if (name === "PLATFORM_INTERNAL_TOKEN") return TOKEN;
    return undefined;
  });
  return stub;
}

function request(): Request {
  return new Request("https://app.weareheadless.com/api/public/portfolio", {
    headers: { accept: "application/json", origin: "https://weareheadless.com" },
  });
}

function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) keysOf(item, out);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.add(key);
      keysOf(item, out);
    }
  }
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  mocks.database.mockResolvedValue(database);
  seedDeclarations(fixture.config.portfolio.sites as DeclarationRowInput[]);
});

afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

describe("public portfolio projection", () => {
  it("matches the recorded legacy response shape exactly", () => {
    const declared: PortfolioDeclaration[] = declarationsFromEntries(fixture.config.portfolio.sites);
    expect(declared.map((site) => site.domain)).toEqual(fixture.requestedDomains);
    expect(buildPortfolio(declared, fixture.source)).toEqual(fixture.expected);
  });

  it("normalizes domains like the legacy declaration did", () => {
    expect(domainKey(" HTTPS://WWW.Example.COM/path/ ")).toBe("example.com");
    expect(domainKey("https://www.alpha.test/path")).toBe("alpha.test");
    expect(domainKey("beta.test.")).toBe("beta.test");
  });

  it("keeps the payload percentage-only: no absolute traffic counts or page URLs", () => {
    const payload = buildPortfolio(declarationsFromEntries(fixture.config.portfolio.sites), fixture.source);
    const keys = keysOf(payload);
    for (const forbidden of [
      "sessions",
      "traffic",
      "visits",
      "requests",
      "impressions",
      "clicks",
      "accepted",
      "delivered",
      "users",
      "pageviews",
      "pages",
      "queries",
      "urls",
    ]) {
      expect(keys.has(forbidden)).toBe(false);
    }
    const serialized = JSON.stringify(payload);
    for (const absolute of ["123456", "55555", "4242", "8000", "999"]) {
      expect(serialized).not.toContain(absolute);
    }
    expect(payload.sites[0]!.fixes).toEqual({ deliveredPct: 75 });
    expect(payload.totals.fixes).toBe(79);
  });
});

describe("GET /api/public/portfolio", () => {
  it("reads declared sites from D1, calls CrawlSEO through the platform bearer, and answers the legacy shape with public CORS and cache", async () => {
    const stub = await useStub((): StubReply => ({ json: fixture.source }));

    const first = await GET();
    expect(first.status).toBe(200);
    expect(first.headers.get("access-control-allow-origin")).toBe("*");
    expect(first.headers.get("cache-control")).toContain("s-maxage=600");
    expect(first.headers.get("content-type")).toContain("application/json");
    expect(await first.json()).toEqual(fixture.expected);

    expect(stub.requests).toHaveLength(1);
    const call = stub.requests[0]!;
    expect(call.method).toBe("GET");
    expect(call.pathname).toBe("/crawlseo/api/internal/portfolio");
    expect(call.query.get("domains")).toBe(fixture.requestedDomains.join(","));
    expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);

    // A second read within the cache window does not call the source again.
    const second = await GET();
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual(fixture.expected);
    expect(stub.requests).toHaveLength(1);
  });

  it("answers CORS preflight for public GET", () => {
    const response = OPTIONS();
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toContain("GET");
  });

  it("fails soft with the { error } shape and no-store when the source is unavailable", async () => {
    await useStub((): StubReply => ({ status: 502, json: { error: "upstream unavailable" } }));

    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual({ error: "the portfolio source is unavailable" });
  });

  it("fails soft when CrawlSEO is not configured, without inventing numbers", async () => {
    mocks.setting.mockResolvedValue(undefined);

    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ error: "the portfolio source is unavailable" });
  });

  it("fails soft and does not call CrawlSEO when no site is declared visible", async () => {
    sqlite.exec("DELETE FROM portfolio_sites");
    const stub = await useStub((): StubReply => ({ json: fixture.source }));

    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ error: "no site is declared visible" });
    expect(stub.requests).toHaveLength(0);
  });
});

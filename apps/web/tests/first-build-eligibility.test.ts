import { beforeEach, describe, expect, it, vi } from "vitest";

import type { D1Database } from "@/lib/d1";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The first build runs only on an untouched template site.
 *
 * Astrid's imported site kept its intake brief with `brief_used_at` empty, so opening her
 * workspace ran a first build that rewrote the imported catalogue, theme and menus. A brief is
 * not enough: the site's content must still be exactly what the template installed (every entry
 * and revision has no author). The check is server-side, the claim is still one atomic UPDATE,
 * and the importer closes the first build through an ops route before writing content.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as D1Database,
  api: null as null | ((path: string) => Promise<unknown>),
  siteApiCalls: [] as string[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  requireSetting: async (name: string) =>
    name === "OPS_TOKEN" ? "ops-secret" : JSON.stringify({ kty: "EC", crv: "P-256", x: "fixture", y: "fixture", d: "fixture" }),
}));

vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string) => {
    state.siteApiCalls.push(path);
    if (!state.api) throw new Error(`unexpected siteApi ${path}`);
    return await state.api(path);
  },
}));

const { closeFirstBuild, claimFirstBuild, firstBuildEligible, readSiteById } = await import("@/lib/sites");

function freshContent(path: string): unknown {
  const url = new URL(`https://fixture.invalid${path}`);
  const parts = url.pathname.split("/").filter(Boolean);
  const collection = parts[3] ?? "";
  const rest = parts.slice(4);
  if (rest.length === 0) {
    if (collection === "pages") return { items: [{ id: "page-home", authorId: null }] };
    if (collection === "theme" || collection === "code") return { items: [{ id: "site", authorId: null }] };
    return { items: [] };
  }
  if (rest[0] === "trash") {
    return { items: collection === "pages" ? [{ id: "page-old", authorId: null }] : [] };
  }
  if (rest.length === 2 && rest[1] === "revisions") {
    return { items: [{ authorId: null, author: null, editedBy: null }] };
  }
  throw new Error(`unexpected path ${path}`);
}

function world(brief: string | null = "A neighbourhood bakery on Linden Street.") {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, brief) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'emdash', ?)")
    .run(brief);
  state.database = database;
  state.api = async (path) => freshContent(path);
  state.siteApiCalls.length = 0;
  return { database, sqlite };
}

beforeEach(() => {
  world();
});

describe("first-build eligibility", () => {
  it("accepts a ready site whose brief is unused and whose content is exactly the installed template", async () => {
    const { database } = world();
    const site = (await readSiteById(database, "site-a"))!;
    expect(await firstBuildEligible(site)).toBe(true);
    // The template's soft-deleted page is still template: its author is empty.
    expect(state.siteApiCalls.some((path) => path.includes("/pages/trash"))).toBe(true);
  });

  it("claims once atomically, and a second claim loses even with the same stale site row", async () => {
    const { database, sqlite } = world();
    const site = (await readSiteById(database, "site-a"))!;
    expect(await claimFirstBuild(database, site)).toBe(true);
    expect(sqlite.prepare("SELECT brief_used_at FROM sites WHERE id = 'site-a'").get()).toMatchObject({ brief_used_at: expect.any(String) });
    // The same SiteRow still says brief_used_at is null; the UPDATE's condition is the claim.
    expect(await claimFirstBuild(database, site)).toBe(false);
    expect(await firstBuildEligible((await readSiteById(database, "site-a"))!)).toBe(false);
  });

  it("refuses a site whose entry was authored (an import or an earlier write)", async () => {
    const { database, sqlite } = world();
    state.api = async (path) => {
      if (path.includes("/content/products?") && !path.includes("/trash")) {
        return { items: [{ id: "prod-imported", authorId: "user-1" }] };
      }
      return freshContent(path);
    };
    const site = (await readSiteById(database, "site-a"))!;
    expect(await firstBuildEligible(site)).toBe(false);
    expect(await claimFirstBuild(database, site)).toBe(false);
    expect(sqlite.prepare("SELECT brief_used_at FROM sites WHERE id = 'site-a'").get()).toEqual({ brief_used_at: null });
  });

  it("refuses a template entry whose author is null but whose revision was written", async () => {
    const { database } = world();
    state.api = async (path) => {
      if (path.includes("/content/theme/site/revisions")) {
        return { items: [{ authorId: "user-1", author: { id: "user-1", name: "Owner" }, editedBy: null }] };
      }
      return freshContent(path);
    };
    const site = (await readSiteById(database, "site-a"))!;
    expect(await firstBuildEligible(site)).toBe(false);
  });

  it("refuses a trashed entry that somebody authored", async () => {
    const { database } = world();
    state.api = async (path) => {
      if (path.includes("/content/pages/trash")) return { items: [{ id: "page-old", authorId: "user-1" }] };
      return freshContent(path);
    };
    const site = (await readSiteById(database, "site-a"))!;
    expect(await firstBuildEligible(site)).toBe(false);
  });

  it("fails closed when the site's content cannot be read", async () => {
    const { database } = world();
    state.api = async (path) => {
      if (path.includes("/content/faqs?")) throw new Error("the site did not answer");
      return freshContent(path);
    };
    const site = (await readSiteById(database, "site-a"))!;
    expect(await firstBuildEligible(site)).toBe(false);
  });

  it("refuses a site with no brief, a used brief, or another provider without reading its content", async () => {
    const { database } = world(null);
    const noBrief = (await readSiteById(database, "site-a"))!;
    expect(await firstBuildEligible(noBrief)).toBe(false);
    expect(state.siteApiCalls).toEqual([]);

    const second = world();
    await second.database.prepare("UPDATE sites SET brief_used_at = '2026-12-18T00:00:00Z' WHERE id = 'site-a'").run();
    expect(await firstBuildEligible((await readSiteById(second.database, "site-a"))!)).toBe(false);
    expect(state.siteApiCalls).toEqual([]);

    const third = world();
    await third.database.prepare("UPDATE sites SET provider = 'wix' WHERE id = 'site-a'").run();
    expect(await firstBuildEligible((await readSiteById(third.database, "site-a"))!)).toBe(false);
    expect(state.siteApiCalls).toEqual([]);
  });

  it("closes the first build idempotently, so an import's brief can never start one later", async () => {
    const { database, sqlite } = world();
    expect(await closeFirstBuild(database, "site-a")).toBe(true);
    expect(sqlite.prepare("SELECT brief_used_at FROM sites WHERE id = 'site-a'").get()).toMatchObject({ brief_used_at: expect.any(String) });
    expect(await closeFirstBuild(database, "site-a")).toBe(false);
    expect(await firstBuildEligible((await readSiteById(database, "site-a"))!)).toBe(false);
  });
});

describe("the close-first-build ops route", () => {
  it("requires the ops token, finds the site and sets brief_used_at", async () => {
    const { database, sqlite } = world();
    const { POST } = await import("@/app/api/ops/close-first-build/route");

    const anonymous = await POST(
      new Request("https://app.test/api/ops/close-first-build", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ siteId: "site-a" }),
      }),
    );
    expect(anonymous.status).toBe(403);
    expect(sqlite.prepare("SELECT brief_used_at FROM sites WHERE id = 'site-a'").get()).toEqual({ brief_used_at: null });

    const closed = await POST(
      new Request("https://app.test/api/ops/close-first-build", {
        method: "POST",
        headers: { authorization: "Bearer ops-secret", "content-type": "application/json" },
        body: JSON.stringify({ siteId: "site-a" }),
      }),
    );
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({ siteId: "site-a", closed: true });
    expect(sqlite.prepare("SELECT brief_used_at FROM sites WHERE id = 'site-a'").get()).toMatchObject({ brief_used_at: expect.any(String) });
    expect(await firstBuildEligible((await readSiteById(database, "site-a"))!)).toBe(false);

    const missing = await POST(
      new Request("https://app.test/api/ops/close-first-build", {
        method: "POST",
        headers: { authorization: "Bearer ops-secret", "content-type": "application/json" },
        body: JSON.stringify({ siteId: "no-such-site" }),
      }),
    );
    expect(missing.status).toBe(404);
  });
});

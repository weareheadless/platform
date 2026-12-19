import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
}));

vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner" }) }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/app/c/[customerId]/site/[siteId]/history/actions", () => ({
  undoHistoryAction: async () => undefined,
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix')")
    .run();
  state.database = database;
  state.sqlite = sqlite;
  return { database, sqlite };
}

function release(
  sqlite: Database.Database,
  input: { id: string; kind?: string; proposal?: string | null; review?: string | null; finished: string },
) {
  sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, state, requested_by, created_at, finished_at, kind, review_id) VALUES (?, 'site-a', ?, 'owner/site', 'main', 'succeeded', 'owner', ?, ?, ?, ?)",
    )
    .run(input.id, input.proposal ?? null, input.finished, input.finished, input.kind ?? "release", input.review ?? null);
}

async function renderHistory() {
  const { default: SiteHistoryPage } = await import("@/app/c/[customerId]/site/[siteId]/history/page");
  const element = await SiteHistoryPage({
    params: Promise.resolve({ customerId: "tenant-a", siteId: "site-a" }),
  });
  return renderToStaticMarkup(element);
}

describe("the history page with releases", () => {
  it("shows a published release with its proposal title, date, status and review link, and no connector undo", async () => {
    const { sqlite } = world();
    sqlite
      .prepare(
        "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, status, author, created_at) VALUES ('p1', 'site-a', 'tenant-a', 'Put Riviera Maya under your name', 'main', '', 0, '[]', 'released', 'owner', '2026-12-09T20:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO site_reviews (id, site_id, customer_id, status, proposal_id, created_at) VALUES ('rev-1', 'site-a', 'tenant-a', 'published', 'p1', '2026-12-09T20:00:00Z')",
      )
      .run();
    release(sqlite, { id: "rel-1", proposal: "p1", review: "rev-1", finished: "2026-12-09T22:04:00.000Z" });

    const html = await renderHistory();
    expect(html).toContain("Put Riviera Maya under your name");
    expect(html).toContain("Published");
    expect(html).toContain("/c/tenant-a/preview/p1?r=rev-1");
    expect(html).toContain("9 Dec");
    expect(html).not.toContain("Roll back");
    expect(html).not.toContain("undoHistoryAction");
  });

  it("shows a rollback as a rollback without a review link", async () => {
    const { sqlite } = world();
    release(sqlite, { id: "rel-rb", kind: "rollback", finished: "2026-12-09T23:05:00.000Z" });

    const html = await renderHistory();
    expect(html).toContain("Rollback");
    expect(html).toContain("Rolled back");
    expect(html).not.toContain("/preview/");
    expect(html).not.toContain("Roll back");
  });

  it("omits a review id that belongs to another site", async () => {
    const { sqlite } = world();
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-b', 'tenant-a', 'https://other.invalid', 'ready', 'wix')")
      .run();
    sqlite
      .prepare(
        "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, status, author, created_at) VALUES ('p1', 'site-a', 'tenant-a', 'New headline', 'main', '', 0, '[]', 'released', 'owner', '2026-12-09T20:00:00Z')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO site_reviews (id, site_id, customer_id, status, proposal_id, created_at) VALUES ('rev-other', 'site-b', 'tenant-a', 'published', 'p1', '2026-12-09T20:00:00Z')",
      )
      .run();
    release(sqlite, { id: "rel-1", proposal: "p1", review: "rev-other", finished: "2026-12-09T22:04:00.000Z" });

    const html = await renderHistory();
    expect(html).toContain("/c/tenant-a/preview/p1");
    expect(html).not.toContain("rev-other");
  });
});

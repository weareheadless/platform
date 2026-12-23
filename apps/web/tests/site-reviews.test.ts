import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Durable review records owned by the dashboard.
 *
 * A review is a code proposal's row: no content is frozen into it, because a review renders the
 * staged commit over the live CMS. Earlier ready reviews are explicitly superseded;
 * publishing/published rows are untouched and old rows stay readable by id.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  requests: [] as { method: string; path: string; body: string | null }[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

let database: import("@/lib/d1").D1Database;
let sqlite: Database.Database;
let site: import("@/lib/sites").SiteRow;


beforeEach(async () => {
  process.env.SESSION_SECRET = "test-secret";
  state.requests = [];

  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://site.test', 'ready', 'emdash', 'owner/site')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  state.database = database;
  const { readSiteById } = await import("@/lib/sites");
  site = (await readSiteById(database, "site-a"))!;

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    state.requests.push({ method, path: url.pathname, body: typeof init?.body === "string" ? init.body : null });
    if (url.hostname !== "workspace.test") return new Response("Not found", { status: 404 });
    const headers = { "content-type": "application/json" };
    if (url.pathname.includes("/live")) {
      return new Response("<!doctype html><html><body>the revision document</body></html>", {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-preview-revision": "rev-a",
          "x-preview-state": "live",
        },
      });
    }
    return new Response("Not found", { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("recording a review", () => {
  it("stores one proposal row with no content, and a repeat returns the same row", async () => {
    const { recordReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, site, {
      message: "Edit the header",
      proposalId: "proposal-1",
      identity: "rev-aaaa1111bbbb2222",
      author: "owner",
    });

    const rows = sqlite.prepare("SELECT * FROM site_reviews").all() as {
      id: string;
      status: string;
      proposal_id: string | null;
      change_id: string | null;
      source_json: string;
      content_contract: string | null;
      content_digest: string | null;
      content_text: string | null;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(review.id);
    expect(rows[0]!.status).toBe("ready");
    expect(rows[0]!.proposal_id).toBe("proposal-1");
    expect(rows[0]!.change_id).toBeNull();
    expect(rows[0]!.source_json).toBe(JSON.stringify({ identity: "rev-aaaa1111bbbb2222" }));
    expect(rows[0]!.content_contract).toBeNull();
    expect(rows[0]!.content_digest).toBeNull();
    expect(rows[0]!.content_text).toBeNull();

    const again = await recordReview(database, site, {
      message: "Edit the header again",
      proposalId: "proposal-1",
      identity: "rev-aaaa1111bbbb2222",
      author: "owner",
    });
    expect(again.id).toBe(review.id);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM site_reviews").get() as { count: number }).count).toBe(1);
    expect(state.requests).toEqual([]);
  });

  it("supersedes earlier ready reviews, leaves publishing/published rows alone, and keeps old rows readable", async () => {
    const { recordReview, readReview, currentReview } = await import("@/lib/site-reviews");
    const first = await recordReview(database, site, { message: "One", proposalId: "p1", identity: "rev-1", author: "owner" });
    const second = await recordReview(database, site, { message: "Two", proposalId: "p2", identity: "rev-2", author: "owner" });

    expect((await readReview(database, first.id))!.status).toBe("superseded");
    const old = (await readReview(database, first.id))!;
    expect(old.superseded_by).toBe(second.id);
    expect(old.finished_at).not.toBeNull();
    expect(old.proposal_id).toBe("p1");
    expect((await currentReview(database, "site-a"))!.id).toBe(second.id);

    // A published row and a publishing row are never altered by a newer review.
    sqlite.prepare("UPDATE site_reviews SET status = 'published' WHERE id = ?").run(second.id);
    const third = await recordReview(database, site, { message: "Three", proposalId: "p3", identity: "rev-3", author: "owner" });
    expect((await readReview(database, second.id))!.status).toBe("published");
    expect((await readReview(database, second.id))!.superseded_by).toBeNull();

    sqlite.prepare("UPDATE site_reviews SET status = 'publishing' WHERE id = ?").run(third.id);
    const fourth = await recordReview(database, site, { message: "Four", proposalId: "p4", identity: "rev-4", author: "owner" });
    expect((await readReview(database, second.id))!.status).toBe("published");
    expect((await readReview(database, third.id))!.status).toBe("publishing");
    expect((await readReview(database, third.id))!.superseded_by).toBeNull();
    expect((await readReview(database, fourth.id))!.status).toBe("ready");

    // A ready row is still superseded when the next review is inserted.
    const fifth = await recordReview(database, site, { message: "Five", proposalId: "p5", identity: "rev-5", author: "owner" });
    const superseded = (await readReview(database, fourth.id))!;
    expect(superseded.status).toBe("superseded");
    expect(superseded.superseded_by).toBe(fifth.id);
    expect((await readReview(database, second.id))!.status).toBe("published");
    expect((await readReview(database, third.id))!.status).toBe("publishing");
    expect((await currentReview(database, "site-a"))!.id).toBe(fifth.id);
  });
});

describe("claiming and settling a review", () => {
  it("claims a ready review exactly once and refuses every other status", async () => {
    const { recordReview, claimReview, readReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, site, {
      message: "Claim me",
      proposalId: "proposal-claim",
      identity: "rev-claim",
      author: "owner",
    });

    await expect(claimReview(database, "site-a", review.id)).resolves.toBe(true);
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    // A second claim cannot win the same review.
    await expect(claimReview(database, "site-a", review.id)).resolves.toBe(false);
    // Another site cannot claim it either.
    await expect(claimReview(database, "site-other", review.id)).resolves.toBe(false);

    for (const status of ["preparing", "publishing", "published", "failed", "superseded"] as const) {
      const other = await recordReview(database, site, {
        message: `Status ${status}`,
        proposalId: `proposal-${status}`,
        identity: `rev-${status}`,
        author: "owner",
      });
      sqlite.prepare("UPDATE site_reviews SET status = ? WHERE id = ?").run(status, other.id);
      await expect(claimReview(database, "site-a", other.id)).resolves.toBe(false);
      expect((sqlite.prepare("SELECT status FROM site_reviews WHERE id = ?").get(other.id) as { status: string }).status).toBe(status);
    }
  });

  it("settles terminal outcomes with finished_at and error, and clears them when returning to ready", async () => {
    const { recordReview, claimReview, settleReview, readReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, site, {
      message: "Settle me",
      proposalId: "proposal-settle",
      identity: "rev-settle",
      author: "owner",
    });

    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    await settleReview(database, review.id, "published");
    let settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("published");
    expect(settled.finished_at).not.toBeNull();
    expect(settled.error).toBeNull();

    await settleReview(database, review.id, "failed", "the build failed");
    settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("failed");
    expect(settled.finished_at).not.toBeNull();
    expect(settled.error).toBe("the build failed");

    await settleReview(database, review.id, "ready");
    settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("ready");
    expect(settled.finished_at).toBeNull();
    expect(settled.error).toBeNull();

    await settleReview(database, review.id, "superseded");
    settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("superseded");
    expect(settled.finished_at).not.toBeNull();
    expect(settled.error).toBeNull();
  });
});

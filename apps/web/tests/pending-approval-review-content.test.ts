import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteApiError } from "@platform/sites";

/**
 * The review beside the window, when the owner approves a held content change.
 *
 * A frozen review row is claimed exactly once from `ready` before anything is applied, and settled
 * `published` (or `failed`/`ready` when the apply fails). The workspace's frozen review content is
 * never rewritten after approval: the next turn freezes a new review. A legacy pending change with
 * no review row keeps the previous behaviour, and nothing asks the workspace to rebuild anything.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  /** The words the live site serves now; an approval moves this to `nextPage`. */
  page: "Spring offers" as string,
  nextPage: "Spring offers, extended" as string,
  /** What the draft gateway reports for the live revision; a stale base moves this to `live-2`. */
  liveRevision: "live-1" as string,
  /** When set, publishing the draft fails instead of applying. */
  failPublish: null as string | null,
  /** How many times the draft gateway actually published the held change. */
  publishCalls: 0,
  /** Every call the fake workspace received, so what it was *not* asked is assertable. */
  workspace: [] as { method: string; path: string; body: string | null }[],
  logged: [] as string[],
}));

const IDENTITY = "rev-5f6a7b8c9d0e1f20";

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));
vi.mock("@/lib/env", () => ({ requireSetting: async () => "{}", setting: async () => undefined }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: {} }) }));
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "mcp-token",
}));
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string) => {
    const answered = await fetch(`https://site.test${path}`);
    if (!answered.ok) throw new SiteApiError(`${path} → ${answered.status}`, answered.status);
    return answered.json();
  },
}));
vi.mock("@/lib/snapshots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/snapshots")>()),
  takeSnapshot: async () => ({ snapshotId: null }),
}));
vi.mock("@/lib/site-pending", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/site-pending")>();
  const gateway = {
    view: async () => ({
      live: { title: state.page },
      draft: { title: state.nextPage },
      liveRevision: state.liveRevision,
      draftRevision: "draft-1",
      rev: "rev-token-page",
      title: "Spring offers",
    }),
    publish: async () => {
      if (state.failPublish) throw new Error(state.failPublish);
      state.publishCalls += 1;
      state.page = state.nextPage;
    },
    discard: async () => undefined,
    delete: async () => undefined,
  };
  return {
    ...actual,
    applyPending: (database: Parameters<typeof actual.applyPending>[0], site: Parameters<typeof actual.applyPending>[1], id: string, author: string) =>
      actual.applyPending(database, site, id, author, gateway),
  };
});

beforeEach(async () => {
  const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://site.test', 'ready', 'emdash', 'owner/site')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  state.database = database;
  state.sqlite = sqlite;
  state.page = "Spring offers";
  state.liveRevision = "live-1";
  state.failPublish = null;
  state.publishCalls = 0;
  state.workspace = [];
  state.logged = [];

  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    state.logged.push(args.map((arg) => String(arg)).join(" "));
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "site.test") {
      if (url.pathname === "/_emdash/api/mcp") {
        const call = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string; arguments?: Record<string, unknown> } };
        const args = call.params?.arguments ?? {};
        const answer =
          call.params?.name === "menu_list"
            ? [{ name: "primary", label: "Primary" }]
            : call.params?.name === "menu_get"
              ? { name: args.name, label: "Primary", items: [{ id: "m1", label: "Home", type: "custom", customUrl: "/" }] }
              : { title: "Fixture Site" };
        return new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url.pathname === "/_emdash/api/schema/collections") {
        return new Response(JSON.stringify({ items: [{ slug: "pages", urlPattern: "/{slug}" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const content = url.pathname.split("/_emdash/api/content/")[1];
      if (content === "pages") {
        return new Response(JSON.stringify({ items: [{ id: "pg_home" }], nextCursor: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (content === "pages/pg_home") {
        return new Response(
          JSON.stringify({
            item: { id: "pg_home", slug: "home", status: "published", published_at: "2026-03-01T00:00:00Z", data: { title: state.page } },
            _rev: "rev-token-page",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (content && !content.includes("/")) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ item: null }), { status: 200, headers: { "content-type": "application/json" } });
    }

    if (url.hostname === "workspace.test") {
      state.workspace.push({ method: init?.method ?? "GET", path: url.pathname, body: typeof init?.body === "string" ? init.body : null });
      if (url.pathname.endsWith("/preview")) {
        return new Response(JSON.stringify({ attempt: { identity: IDENTITY, state: "prepared" }, serving: IDENTITY }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.pathname.endsWith("/review-content")) {
        return new Response(JSON.stringify({ identity: IDENTITY, digest: "unexpected", bytes: 2_048 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "unexpected workspace route" }), { status: 404 });
    }

    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A held change on this site: the publish of the draft the owner was shown. */
async function held(database: import("@/lib/d1").D1Database) {
  const { createPending } = await import("@/lib/site-pending");
  const { readSiteById } = await import("@/lib/sites");
  const site = (await readSiteById(database, "site-a"))!;
  const change = await createPending(
    database,
    site,
    "Extend the spring offer.",
    [
      {
        tool: "publish_draft",
        args: { collection: "pages", id: "pg_home", title: "Spring offers" },
        swaps: [],
        expect: { live_revision: "live-1", draft_revision: "draft-1" },
      },
    ],
    "webmaster",
  );
  return { site, change };
}

/** A frozen review for a held change, ready for approval, storing its exact calls and bases. */
async function freezeFor(changeId: string, site?: import("@/lib/sites").SiteRow) {
  const { freezeReview } = await import("@/lib/site-reviews");
  const { readSiteById } = await import("@/lib/sites");
  const { readPending } = await import("@/lib/site-pending");
  const change = await readPending(state.database, changeId);
  return freezeReview(state.database, site ?? (await readSiteById(state.database, "site-a"))!, {
    message: "Extend the spring offer.",
    changeId,
    identity: IDENTITY,
    author: "webmaster",
    calls: change?.calls ?? [],
  });
}

/** The approval always ends in a redirect out of the editor; that is how it reports success. */
async function approve(changeId: string, reviewId?: string | null) {
  const { approvePendingAction } = await import("@/app/c/[customerId]/preview/actions");
  return approvePendingAction("tenant-a", "site-a", changeId, reviewId).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
    throw error;
  });
}

const contentWrites = () => state.workspace.filter((call) => call.path.endsWith("/review-content"));

describe("approving a held content change with a frozen review", () => {
  it("claims a ready review once, applies, settles it published, and never rewrites the workspace content", async () => {
    const { site, change } = await held(state.database);
    const review = await freezeFor(change.id, site);
    expect(review.status).toBe("ready");
    const beforeText = review.content_text;
    const beforeDigest = review.content_digest;

    await approve(change.id, review.id);

    expect(state.publishCalls).toBe(1);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "applied" });
    expect(contentWrites()).toEqual([]);
    expect(state.workspace).toEqual([]);

    const { readReview } = await import("@/lib/site-reviews");
    const after = (await readReview(state.database, review.id))!;
    expect(after.status).toBe("published");
    expect(after.finished_at).not.toBeNull();
    expect(after.error).toBeNull();
    // The stored content is immutable.
    expect(after.content_text).toBe(beforeText);
    expect(after.content_digest).toBe(beforeDigest);

    const messages = state.sqlite!.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("Approved: Extend the spring offer.. It is live on the site now.");
  });

  it("refuses a second press once the review is published or publishing, and applies nothing again", async () => {
    const { site, change } = await held(state.database);
    const review = await freezeFor(change.id, site);

    await approve(change.id, review.id);
    expect(state.publishCalls).toBe(1);

    // The tab presses again: the pending row is still open in this scenario (as if two presses raced
    // and the review had already been settled by the first).
    state.sqlite!.prepare("UPDATE pending_changes SET status = 'pending' WHERE id = ?").run(change.id);
    await approve(change.id, review.id);

    expect(state.publishCalls).toBe(1);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });
    const messages = state.sqlite!.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("already been published or replaced");

    // The same is true while another press has claimed it.
    state.sqlite!.prepare("UPDATE pending_changes SET status = 'pending' WHERE id = ?").run(change.id);
    state.sqlite!.prepare("UPDATE site_reviews SET status = 'publishing', finished_at = NULL WHERE id = ?").run(review.id);
    await approve(change.id, review.id);
    expect(state.publishCalls).toBe(1);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });
  });

  it("refuses a superseded review and applies nothing", async () => {
    const { site, change } = await held(state.database);
    const review = await freezeFor(change.id, site);
    // A newer review for the site supersedes the earlier ready row.
    const { freezeReview } = await import("@/lib/site-reviews");
    const newer = await freezeReview(state.database, site, {
      message: "Another review",
      changeId: "other-change",
      identity: "rev-9999888877776666",
      author: "webmaster",
    });
    expect(newer.id).not.toBe(review.id);

    await approve(change.id, review.id);

    expect(state.publishCalls).toBe(0);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });
    const { readReview } = await import("@/lib/site-reviews");
    expect((await readReview(state.database, review.id))!.status).toBe("superseded");
    const messages = state.sqlite!.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("already been published or replaced");
  });

  it("marks the review failed when apply throws after external writes may have happened, and never replays it", async () => {
    const { site, change } = await held(state.database);
    const review = await freezeFor(change.id, site);
    state.failPublish = "the draft could not be published";

    await approve(change.id, review.id);

    expect(state.publishCalls).toBe(0);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });
    const { readReview } = await import("@/lib/site-reviews");
    const failed = (await readReview(state.database, review.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("may have partly reached the site");
    expect(failed.error).toContain("the draft could not be published");
    expect(failed.finished_at).not.toBeNull();
    const messages = state.sqlite!.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("may already be on your live site");

    // Even after the transient failure clears, this failed review cannot be replayed.
    state.failPublish = null;
    await approve(change.id, review.id);
    expect(state.publishCalls).toBe(0);
    expect((await readReview(state.database, review.id))!.status).toBe("failed");
  });

  it("settles the review failed when the apply failed on a stale base", async () => {
    const { site, change } = await held(state.database);
    const review = await freezeFor(change.id, site);
    state.liveRevision = "live-2";

    await approve(change.id, review.id);

    expect(state.publishCalls).toBe(0);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "stale" });
    const { readReview } = await import("@/lib/site-reviews");
    const failed = (await readReview(state.database, review.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("The site changed since this was prepared");
    expect(failed.finished_at).not.toBeNull();
  });

  it("refuses a hosted repository pending change with no stored review", async () => {
    const { change } = await held(state.database);

    await approve(change.id);

    expect(state.publishCalls).toBe(0);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });
    const messages = state.sqlite!.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("This preview has not been prepared");
  });

  it("binds two stored reviews for one change to their exact ids: the superseded id refuses, the current id applies", async () => {
    const { site, change } = await held(state.database);
    const older = await freezeFor(change.id, site);
    const { freezeReview, readReview } = await import("@/lib/site-reviews");
    const { readPending } = await import("@/lib/site-pending");
    const pending = (await readPending(state.database, change.id))!;
    const newer = await freezeReview(state.database, site, {
      message: "Extend the spring offer.",
      changeId: change.id,
      identity: IDENTITY,
      author: "webmaster",
      calls: pending.calls,
      content: { contract: "content-v1", digest: "", body: { settings: { title: "Fixture Site" }, menus: {}, entries: { pages: [] } } },
    });
    expect(newer.id).not.toBe(older.id);
    expect((await readReview(state.database, older.id))!.status).toBe("superseded");

    await approve(change.id, older.id);
    expect(state.publishCalls).toBe(0);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });

    await approve(change.id, newer.id);
    expect(state.publishCalls).toBe(1);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "applied" });
    expect((await readReview(state.database, newer.id))!.status).toBe("published");
  });

  it("refuses approval when the pending change's calls or bases no longer match the stored review", async () => {
    const { site, change } = await held(state.database);
    const review = await freezeFor(change.id, site);
    // The pending row moved to another operation/base after the review froze its display.
    const movedCalls = [
      {
        tool: "publish_draft",
        args: { collection: "pages", id: "pg_home", title: "Spring offers" },
        swaps: [],
        expect: { live_revision: "live-2", draft_revision: "draft-2" },
      },
    ];
    state.sqlite!.prepare("UPDATE pending_changes SET calls_json = ? WHERE id = ?").run(JSON.stringify(movedCalls), change.id);

    await approve(change.id, review.id);

    expect(state.publishCalls).toBe(0);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });
    const { readReview } = await import("@/lib/site-reviews");
    const failed = (await readReview(state.database, review.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("no longer matches the preview");
  });

  it("lets only one of two concurrent presses claim and apply the review", async () => {
    const { site, change } = await held(state.database);
    const review = await freezeFor(change.id, site);

    await Promise.all([approve(change.id, review.id), approve(change.id, review.id)]);

    expect(state.publishCalls).toBe(1);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "applied" });
    const { readReview } = await import("@/lib/site-reviews");
    expect((await readReview(state.database, review.id))!.status).toBe("published");
  });

  it("still approves a legacy pending change with no review row on a site with no repository", async () => {
    state.sqlite!.prepare("UPDATE sites SET code_repo = NULL WHERE id = 'site-a'").run();
    const { change } = await held(state.database);

    await approve(change.id);

    expect(state.publishCalls).toBe(1);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "applied" });
    expect((state.sqlite!.prepare("SELECT COUNT(*) AS n FROM site_reviews").get() as { n: number }).n).toBe(0);
    expect(state.workspace).toEqual([]);
  });
});

describe("discarding a held content change", () => {
  it("settles a ready review superseded, and leaves published rows alone", async () => {
    const { site, change } = await held(state.database);
    const review = await freezeFor(change.id, site);
    const { discardPendingAction } = await import("@/app/c/[customerId]/preview/actions");
    await discardPendingAction("tenant-a", "site-a", change.id, review.id).catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
      throw error;
    });
    const { readReview } = await import("@/lib/site-reviews");
    expect((await readReview(state.database, review.id))!.status).toBe("superseded");
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "withdrawn" });

    // A published review is not touched by a later discard.
    const second = await held(state.database);
    const published = await freezeFor(second.change.id, site);
    state.sqlite!.prepare("UPDATE site_reviews SET status = 'published' WHERE id = ?").run(published.id);
    await discardPendingAction("tenant-a", "site-a", second.change.id, published.id).catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
      throw error;
    });
    expect((await readReview(state.database, published.id))!.status).toBe("published");
  });

  it("discards the exact review named, refusing a stale superseded id and leaving a newer review alone", async () => {
    const { site, change } = await held(state.database);
    const older = await freezeFor(change.id, site);
    const { freezeReview, readReview } = await import("@/lib/site-reviews");
    const { readPending } = await import("@/lib/site-pending");
    const pending = (await readPending(state.database, change.id))!;
    const newer = await freezeReview(state.database, site, {
      message: "Extend the spring offer.",
      changeId: change.id,
      identity: IDENTITY,
      author: "webmaster",
      calls: pending.calls,
      content: { contract: "content-v1", digest: "", body: { settings: { title: "Fixture Site" }, menus: {}, entries: { pages: [] } } },
    });
    const { discardPendingAction } = await import("@/app/c/[customerId]/preview/actions");
    const discard = (id: string) =>
      discardPendingAction("tenant-a", "site-a", change.id, id).catch((error: unknown) => {
        if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
        throw error;
      });

    await discard(older.id);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });
    expect((await readReview(state.database, newer.id))!.status).toBe("ready");

    await discard(newer.id);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "withdrawn" });
    expect((await readReview(state.database, newer.id))!.status).toBe("superseded");
    expect((await readReview(state.database, older.id))!.status).toBe("superseded");
  });
});

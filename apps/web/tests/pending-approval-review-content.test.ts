import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteApiError } from "@platform/sites";

/**
 * The review beside the window, after the owner approves a held content change.
 *
 * Approving publishes words; it moves no source. The revision the preview draws therefore keeps its
 * identity while the content that revision renders is exactly what changed — and the review is
 * frozen against that identity, so unless it is written again the window keeps drawing the words
 * from before the press under the same source revision. That is the content-only case: no rebuild,
 * no prepare, and the publication is the only thing that happened.
 *
 * These tests hold the behaviour the dashboard's own path must have: the approval writes the
 * review's content once, for the identity the workspace says it is serving, with a digest that
 * differs from the one before the press; the approval succeeds whether or not that write does; a
 * site with no prepared revision is skipped; and nothing asks the workspace to prepare, rebuild or
 * deploy anything.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  /** The words the live site serves now; an approval moves this to `nextPage`. */
  page: "Spring offers" as string,
  nextPage: "Spring offers, extended" as string,
  /** What the workspace answers for `/preview`: the revision it holds and the one it serves. */
  preview: { identity: "rev-5f6a7b8c9d0e1f20" as string | null, state: "prepared" as string, serving: "rev-5f6a7b8c9d0e1f20" as string | null },
  /** Every call the fake workspace received, so what it was *not* asked is assertable. */
  workspace: [] as { method: string; path: string; body: string | null }[],
  /** The workspace refuses the content write, the way a replaced container does. */
  refuseWrite: false,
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
// The sealed token is not what this test is about: the content's read is.
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "mcp-token",
}));
// The site's authenticated reads, without a signing key: the fetch below answers their paths.
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string) => {
    const answered = await fetch(`https://site.test${path}`);
    if (!answered.ok) throw new SiteApiError(`${path} → ${answered.status}`, answered.status);
    return answered.json();
  },
}));
// The pre-approval snapshot is a full read of the live site and the bucket behind it; the approval's
// own behaviour is what this file holds, and the action already tolerates a snapshot that fails.
vi.mock("@/lib/snapshots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/snapshots")>()),
  takeSnapshot: async () => ({ snapshotId: null }),
}));
/* The approval publishes exactly the versions the owner was shown. Which drafts exist is
   `tests/site-drafts.test.ts`'s subject; here the real `applyPending` runs against one held draft, so
   the change really is marked applied and really refuses a moved entry. */
vi.mock("@/lib/site-pending", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/site-pending")>();
  const gateway = {
    view: async () => ({
      live: { title: "Spring offers" },
      draft: { title: state.nextPage },
      liveRevision: "live-1",
      draftRevision: "draft-1",
      title: "Spring offers",
    }),
    publish: async () => {
      state.page = state.nextPage;
    },
    discard: async () => undefined,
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
  state.preview = { identity: IDENTITY, state: "prepared", serving: IDENTITY };
  state.workspace = [];
  state.refuseWrite = false;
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
        return new Response(JSON.stringify({ attempt: { identity: state.preview.identity, state: state.preview.state }, serving: state.preview.serving }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.pathname.endsWith("/review-content")) {
        if (state.refuseWrite) {
          return new Response(JSON.stringify({ error: "the content store is unavailable" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { digest: string };
        return new Response(JSON.stringify({ identity: IDENTITY, digest: body.digest, bytes: 2_048 }), {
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

/** The approval always ends in a redirect out of the editor; that is how it reports success. */
async function approve(changeId: string) {
  const { approvePendingAction } = await import("@/app/c/[customerId]/preview/actions");
  return approvePendingAction("tenant-a", "site-a", changeId).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
    throw error;
  });
}

const contentWrites = () => state.workspace.filter((call) => call.path.endsWith("/review-content"));

describe("approving a held content change", () => {
  it("writes the review's content once, under its source revision, with the digest of what is live now", async () => {
    const { site, change } = await held(state.database);
    const { buildReviewContent } = await import("@/lib/review-content");
    // What the review showed before the press: the content the site served then.
    const before = await buildReviewContent(state.database, site);

    await approve(change.id);

    const writes = contentWrites();
    expect(writes).toEqual([
      { method: "POST", path: `/v1/workspace/revision/${IDENTITY}/review-content`, body: expect.any(String) },
    ]);
    const posted = JSON.parse(writes[0]!.body!) as { digest: string; content: unknown };
    // The words moved, so the digest names different content than the one before the approval…
    expect(posted.digest).not.toBe(before.digest);
    // …and it is the digest of what the site serves now, not a name made up here.
    const after = await buildReviewContent(state.database, site);
    expect(posted.digest).toBe(after.digest);
    expect(posted.content).toEqual(after.body);

    // The change really is live, and the conversation says so.
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "applied" });
    const messages = state.sqlite!.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("Approved: Extend the spring offer.. It is live on the site now.");
  });

  it("approves the change even when the write is refused, and logs that the review is stale", async () => {
    const { change } = await held(state.database);
    state.refuseWrite = true;

    // No thrown error: the approval reports success, because the change is live either way.
    await expect(approve(change.id)).resolves.toBeNull();

    expect(contentWrites().length).toBe(1);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "applied" });
    const messages = state.sqlite!.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("Approved: Extend the spring offer.");
    expect(messages.some((message) => message.body.includes("was not applied"))).toBe(false);
    // The failure is a log line, with the workspace's own refusal in it.
    expect(state.logged.join("\n")).toContain("site-a was approved, but the review's content could not be refreshed");
    expect(state.logged.join("\n")).toContain("500");
  });

  it("posts nothing for a site whose workspace holds no prepared revision, and still approves", async () => {
    const { change } = await held(state.database);
    state.preview = { identity: null, state: "absent", serving: null };

    await approve(change.id);

    expect(contentWrites()).toEqual([]);
    // It asked the workspace what it has, and stopped there.
    expect(state.workspace.map((call) => call.path)).toEqual(["/v1/workspace/preview"]);
    expect(state.sqlite!.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "applied" });
  });

  it("asks the workspace for nothing but the revision it serves and that review's content", async () => {
    const { change } = await held(state.database);

    await approve(change.id);

    // No prepare, no turn, no wake, no deploy, no second revision: the source is not touched.
    expect(state.workspace.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /v1/workspace/preview",
      `POST /v1/workspace/revision/${IDENTITY}/review-content`,
    ]);
  });
});

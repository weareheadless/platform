import { renderToStaticMarkup } from "react-dom/server";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A pending change on a hosted repository site cannot be approved without a complete ready stored
 * review. A missing or failed review is refused in plain language; a legacy site with no
 * workspace/repository keeps the sketch path exactly as before.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  calls: [] as string[],
}));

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
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

const LIVE = `<!doctype html><html><body><span class="brand">Old words</span></body></html>`;

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  state.calls = [];
  const made = testDatabase();
  state.database = made.database;
  state.sqlite = made.sqlite;
  seedTenant(made.sqlite, "tenant-a");
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo) VALUES ('site-h', 'tenant-a', 'Hosted', 'https://www.example.com', 'ready', 'emdash', 'owner/site')")
    .run();
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider) VALUES ('site-l', 'tenant-a', 'Legacy', 'https://legacy.example.com', 'ready', 'emdash')")
    .run();
  made.sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-h', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    state.calls.push(String(input));
    const url = new URL(String(input));
    if (url.hostname === "workspace.test") {
      return new Response(JSON.stringify({ error: "unexpected workspace call" }), { status: 500 });
    }
    return new Response(LIVE, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  });
});

afterEach(() => vi.unstubAllGlobals());

async function held(siteId: string, message = "Change the brand line") {
  const { createPending } = await import("@/lib/site-pending");
  const { readSiteById } = await import("@/lib/sites");
  const site = (await readSiteById(state.database, siteId))!;
  const change = await createPending(
    state.database,
    site,
    message,
    [
      {
        tool: "publish_draft",
        args: { collection: "pages", id: "home", title: "Home" },
        swaps: [{ find: "Old words", replace: "New words", all: true }],
        expect: { live_revision: "live-1", draft_revision: "draft-1" },
      },
    ],
    "webmaster",
  );
  return { site, change };
}

async function renderPage(siteId: string, changeId: string, reviewId?: string) {
  const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
  const element = await PreviewPage({
    params: Promise.resolve({ customerId: "tenant-a", proposalId: changeId }),
    searchParams: Promise.resolve(reviewId ? { r: reviewId } : {}),
  });
  return renderToStaticMarkup(element);
}

describe("a hosted repository pending change needs a complete ready review", () => {
  it("readChange refuses approval and preview when the review is missing", async () => {
    const { change } = await held("site-h");
    const { readChange } = await import("@/lib/change-view");

    const shown = await readChange(state.database, change.id);
    expect(shown?.approvalProblem).toContain("cannot be approved");
    expect(shown?.previewProblem).toContain("cannot be shown or approved");
    expect(shown?.revision).toBeNull();
  });

  it("readChange refuses approval and preview when the review failed", async () => {
    const { site, change } = await held("site-h");
    const { recordFailedReview } = await import("@/lib/site-reviews");
    const { readChange } = await import("@/lib/change-view");
    const failed = await recordFailedReview(state.database, site, {
      message: change.message,
      changeId: change.id,
      calls: change.calls,
      author: "webmaster",
      error: "The draft could not be read",
    });

    const shown = await readChange(state.database, change.id, failed);
    expect(shown?.approvalProblem).toContain("could not be prepared");
    expect(shown?.approvalProblem).toContain("cannot be approved");
    expect(shown?.previewProblem).toContain("could not be prepared");
    expect(shown?.revision).toBeNull();
  });

  it("readChange refuses approval when the stored review no longer matches the pending calls or bases", async () => {
    const { site, change } = await held("site-h");
    const { freezeReview } = await import("@/lib/site-reviews");
    const { readChange } = await import("@/lib/change-view");
    const review = await freezeReview(state.database, site, {
      message: change.message,
      changeId: change.id,
      identity: "rev-1111222233334444",
      author: "webmaster",
      calls: change.calls,
      content: { contract: "content-v1", digest: "", body: { settings: {}, menus: {}, entries: {} } },
    });
    state.sqlite!
      .prepare("UPDATE pending_changes SET calls_json = ? WHERE id = ?")
      .run(
        JSON.stringify([
          {
            tool: "publish_draft",
            args: { collection: "pages", id: "home", title: "Home" },
            swaps: [],
            expect: { live_revision: "live-2", draft_revision: "draft-2" },
          },
        ]),
        change.id,
      );

    const shown = await readChange(state.database, change.id, review);
    expect(shown?.approvalProblem).toContain("no longer matches the preview");
    expect(shown?.revision?.identity).toBe("rev-1111222233334444");
  });

  it("the preview page shows no Approve, no frame and fetches no live site for a missing review", async () => {
    const { change } = await held("site-h");

    const html = await renderPage("site-h", change.id);

    expect(html).toContain("cannot be shown or approved");
    expect(html).not.toContain("Approve and put it live");
    expect(html).not.toContain("Discard");
    expect(html).not.toContain(`/preview/${change.id}/frame`);
    expect(html).not.toContain("The change, drawn on the live page");
    expect(state.calls.filter((url) => url.includes("www.example.com"))).toEqual([]);
  });

  it("the preview page shows no Approve, no frame and fetches no live site for a failed review", async () => {
    const { site, change } = await held("site-h");
    const { recordFailedReview } = await import("@/lib/site-reviews");
    const failed = await recordFailedReview(state.database, site, {
      message: change.message,
      changeId: change.id,
      calls: change.calls,
      author: "webmaster",
      error: "The draft could not be read",
    });

    const html = await renderPage("site-h", change.id, failed.id);

    expect(html).toContain("could not be prepared");
    expect(html).toContain("cannot be approved");
    expect(html).not.toContain("Approve and put it live");
    expect(html).not.toContain("Discard");
    expect(html).not.toContain(`/preview/${change.id}/frame`);
    expect(state.calls.filter((url) => url.includes("www.example.com"))).toEqual([]);
  });

  it("the preview page draws a ready matching review and binds its exact id into the frame and actions", async () => {
    const { site, change } = await held("site-h");
    const { freezeReview } = await import("@/lib/site-reviews");
    const review = await freezeReview(state.database, site, {
      message: change.message,
      changeId: change.id,
      identity: "rev-1111222233334444",
      author: "webmaster",
      calls: change.calls,
      content: {
        contract: "content-v1",
        digest: "",
        body: { settings: { title: "Hosted" }, menus: {}, entries: {} },
      },
    });

    const html = await renderPage("site-h", change.id, review.id);

    expect(html).toContain("Approve and put it live");
    expect(html).toContain("Discard");
    expect(html).toContain(`r=${review.id}`);
    expect(html).toContain(`c=${review.content_digest}`);
    expect(html).toContain(`/preview/${change.id}/frame?k=`);
    expect(html).toContain("rev-1111222233334444");
  });

  it("a legacy site with no repository/workspace keeps the sketch path and approval without a review id", async () => {
    const { change } = await held("site-l");
    const { readChange } = await import("@/lib/change-view");

    const shown = await readChange(state.database, change.id);
    expect(shown?.approvalProblem).toBeNull();
    expect(shown?.previewProblem).toBeNull();
    expect(shown?.revision).toBeNull();

    const html = await renderPage("site-l", change.id);
    expect(html).toContain("Approve and put it live");
    expect(html).toContain("Discard");
    expect(html).toContain("New words");
    expect(html).not.toContain("?r=");
  });
});

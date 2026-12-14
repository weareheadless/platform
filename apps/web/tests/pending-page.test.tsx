import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The page for a change the assistant prepared on a connected site: the words as they would look,
 * and the owner's approval — which is the only thing that sends them to the site.
 */

vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));

const state = vi.hoisted(() => ({ database: null as unknown as import("@/lib/d1").D1Database }));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

const LIVE = `<!doctype html><html><head><script>window.x=1</script></head>
<body><header><span class="brand__tag-part">Susi MacDonald</span></header></body></html>`;

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  vi.stubGlobal("fetch", async () => new Response(LIVE, { status: 200 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function render(
  create: (database: import("@/lib/d1").D1Database, site: unknown) => Promise<string | { id: string; reviewId?: string }>,
) {
  const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://www.example.com', 'ready', 'wix')")
    .run();
  state.database = database;
  const site = { id: "site-a", customer_id: "tenant-a", url: "https://www.example.com", provider: "wix" };
  const created = await create(database, site);
  const changeId = typeof created === "string" ? created : created.id;
  const reviewId = typeof created === "string" ? undefined : created.reviewId;
  const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
  const element = await PreviewPage({
    params: Promise.resolve({ customerId: "tenant-a", proposalId: changeId }),
    searchParams: Promise.resolve(reviewId ? { r: reviewId } : {}),
  });
  return renderToStaticMarkup(element);
}

describe("a change waiting for the owner", () => {
  it("refuses approval, sketch and frame for a held Wix change", async () => {
    const html = await render(async (database, site) => {
      const { createPending } = await import("@/lib/site-pending");
      const change = await createPending(
        database,
        site as never,
        "SiteText en: “Susi MacDonald” → “Susi MacDonald · Riviera Maya”",
        [
          {
            tool: "content_update",
            args: { collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } },
            swaps: [{ find: "Susi MacDonald", replace: "Susi MacDonald · Riviera Maya" }],
            expect: { en: "Susi MacDonald" },
          },
        ],
        "owner",
      );
      return change.id;
    });
    expect(html).toContain("Ready for you · not live");
    expect(html).toContain("Wix&#x27;s native preview does not include held CMS or Custom Code changes");
    expect(html).toContain("cannot be approved here");
    // No HTML sketch or frame is offered as approval for a held Wix change.
    expect(html).not.toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("Approve and put it live");
    expect(html).not.toContain("Discard");
    expect(html).not.toContain("/frame?k=");
  });

  it("refuses a held Wix change even when its stored review has a revision and digest", async () => {
    const html = await render(async (database, site) => {
      const { createPending } = await import("@/lib/site-pending");
      const { freezeReview } = await import("@/lib/site-reviews");
      const change = await createPending(
        database,
        site as never,
        "SiteText en: “Susi MacDonald” → “Susi MacDonald · Riviera Maya”",
        [
          {
            tool: "content_update",
            args: { collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } },
            swaps: [{ find: "Susi MacDonald", replace: "Susi MacDonald · Riviera Maya" }],
            expect: { en: "Susi MacDonald" },
          },
        ],
        "owner",
      );
      const review = await freezeReview(database, site as never, {
        message: change.message,
        changeId: change.id,
        identity: "rev-held1234567890",
        baseCommit: "abc123",
        author: "owner",
        calls: change.calls,
        content: { contract: "content-v1", digest: "", body: { settings: { title: "Fixture Site" }, menus: {}, entries: {} } },
      });
      return { id: change.id, reviewId: review.id };
    });
    expect(html).toContain("Wix&#x27;s native preview does not include held CMS or Custom Code changes");
    expect(html).toContain("cannot be approved here");
    expect(html).not.toContain("rev-held1234567890");
    expect(html).not.toContain('/frame?k=');
    expect(html).not.toContain("The change, drawn on the live page");
    expect(html).not.toContain("Approve and put it live");
    expect(html).not.toContain("Discard");
  });

  it("shows a replacement notice and no approval or frame when its stored review was superseded", async () => {
    const html = await render(async (database, site) => {
      const { createPending } = await import("@/lib/site-pending");
      const { freezeReview } = await import("@/lib/site-reviews");
      const change = await createPending(
        database,
        site as never,
        "SiteText en: “Susi MacDonald” → “Susi MacDonald · Riviera Maya”",
        [
          {
            tool: "content_update",
            args: { collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } },
            swaps: [{ find: "Susi MacDonald", replace: "Susi MacDonald · Riviera Maya" }],
            expect: { en: "Susi MacDonald" },
          },
        ],
        "owner",
      );
      const old = await freezeReview(database, site as never, {
        message: change.message,
        changeId: change.id,
        identity: "rev-old1234567890",
        author: "owner",
        calls: change.calls,
        content: { contract: "content-v1", digest: "", body: { settings: { title: "Fixture Site" }, menus: {}, entries: {} } },
      });
      const newer = await createPending(database, site as never, "A newer change", [], "owner");
      await freezeReview(database, site as never, {
        message: newer.message,
        changeId: newer.id,
        identity: "rev-new1234567890",
        author: "owner",
        content: { contract: "content-v1", digest: "", body: { settings: { title: "Fixture Site" }, menus: {}, entries: { pages: [] } } },
      });
      return { id: change.id, reviewId: old.id };
    });
    expect(html).toContain("This review has been replaced by a newer change.");
    expect(html).toContain("Reload the workspace to see what is waiting now.");
    expect(html).toContain("See the current change");
    expect(html).toContain('href="/c/tenant-a/site/site-a/edit"');
    expect(html).not.toContain("Approve and put it live");
    expect(html).not.toContain("Discard");
    expect(html).not.toContain("/frame?k=");
    expect(html).not.toContain("<iframe");
  });

  it("refuses retry for a held Wix change after a partial publish", async () => {
    const html = await render(async (database, site) => {
      const { createPending } = await import("@/lib/site-pending");
      const { freezeReview } = await import("@/lib/site-reviews");
      const change = await createPending(
        database,
        site as never,
        "Rename the heading",
        [
          {
            tool: "content_update",
            args: { collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } },
            swaps: [{ find: "Susi MacDonald", replace: "Susi MacDonald · Riviera Maya" }],
            expect: { en: "Susi MacDonald" },
          },
        ],
        "owner",
      );
      const review = await freezeReview(database, site as never, {
        message: change.message,
        changeId: change.id,
        identity: "rev-partial123456",
        author: "owner",
        calls: change.calls,
        content: { contract: "content-v1", digest: "", body: { settings: { title: "Fixture Site" }, menus: {}, entries: {} } },
      });
      await database
        .prepare("UPDATE site_reviews SET status = 'failed', error = ?2, finished_at = ?3 WHERE id = ?1")
        .bind(review.id, "Content changes are live, but the code release failed: network reset", "2026-12-14T10:00:00Z")
        .run();
      await database
        .prepare(
          "INSERT INTO publish_operations (id, site_id, customer_id, review_id, change_id, status, steps_json, error, created_at) VALUES ('op-1', 'site-a', 'tenant-a', ?1, ?2, 'partial', ?3, ?4, '2026-12-14T10:00:00Z')",
        )
        .bind(
          review.id,
          change.id,
          JSON.stringify([
            { name: "content:call:0", status: "succeeded", attempt: 1, detail: null, outcome: null, retryable: true, updatedAt: null },
            { name: "code:dispatch", status: "failed", attempt: 1, detail: "network reset", outcome: null, retryable: true, updatedAt: null },
          ]),
          "Content changes are live, but the code release failed: network reset",
        )
        .run();
      return { id: change.id, reviewId: review.id };
    });
    expect(html).toContain("Partly published · check the result");
    expect(html).toContain("Wix&#x27;s native preview does not include held CMS or Custom Code changes");
    expect(html).toContain("cannot be approved here");
    expect(html).not.toContain("Try publishing again");
    expect(html).not.toContain("Approve and put it live");
    expect(html).not.toContain("Discard");
  });

  it("refuses a held Wix change whose failed publish cannot be replayed", async () => {
    const html = await render(async (database, site) => {
      const { createPending } = await import("@/lib/site-pending");
      const { freezeReview } = await import("@/lib/site-reviews");
      const change = await createPending(database, site as never, "Rename the heading", [], "owner");
      const review = await freezeReview(database, site as never, {
        message: change.message,
        changeId: change.id,
        identity: "rev-stale12345678",
        author: "owner",
        calls: change.calls,
        content: { contract: "content-v1", digest: "", body: { settings: { title: "Fixture Site" }, menus: {}, entries: {} } },
      });
      await database
        .prepare("UPDATE site_reviews SET status = 'failed', error = ?2, finished_at = ?3 WHERE id = ?1")
        .bind(review.id, "The site changed since this was prepared.", "2026-12-14T10:00:00Z")
        .run();
      await database
        .prepare(
          "INSERT INTO publish_operations (id, site_id, customer_id, review_id, change_id, status, steps_json, error, created_at) VALUES ('op-2', 'site-a', 'tenant-a', ?1, ?2, 'failed', ?3, ?4, '2026-12-14T10:00:00Z')",
        )
        .bind(
          review.id,
          change.id,
          JSON.stringify([
            { name: "content:preflight", status: "failed", attempt: 0, detail: "The site changed since this was prepared.", outcome: null, retryable: false, updatedAt: null },
          ]),
          "The site changed since this was prepared.",
        )
        .run();
      return { id: change.id, reviewId: review.id };
    });
    expect(html).toContain("Publish failed · not live");
    expect(html).toContain("Wix&#x27;s native preview does not include held CMS or Custom Code changes");
    expect(html).toContain("cannot be approved here");
    expect(html).not.toContain("Try publishing again");
    expect(html).not.toContain("Approve and put it live");
  });

  it("says the change was not applied when it was discarded, and offers no approval", async () => {
    const html = await render(async (database, site) => {
      const { createPending, withdrawPending } = await import("@/lib/site-pending");
      const change = await createPending(database, site as never, "discarded", [], "owner");
      await withdrawPending(database, site as never, change.id);
      return change.id;
    });
    expect(html).toContain("was not applied");
    expect(html).not.toContain("Approve and put it live");
    expect(html).not.toMatch(/Ready for you/);
  });
});

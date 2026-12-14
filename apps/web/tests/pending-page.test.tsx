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
  it("draws the change on the live page and asks for her approval", async () => {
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
    expect(html).toContain("Nothing on your site has changed");
    // The sketch is the live page with the new words, scripts stripped.
    expect(html).toContain("Susi MacDonald · Riviera Maya");
    // The page's own scripts stay; the frame sandboxes them away from the app.
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).toContain("Approve and put it live");
    expect(html).toContain("Discard");
  });

  it("draws a held change through its stored review revision and carries its digest in the frame URL", async () => {
    let digest = "";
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
      digest = review.content_digest!;
      return { id: change.id, reviewId: review.id };
    });
    expect(html).toContain("rev-held1234567890");
    expect(html).toContain(`c=${digest}`);
    expect(html).toContain('/frame?k=');
    // The revision frame is used, not the old sketch iframe.
    expect(html).toContain("revision rev-held1234567890");
    expect(html).not.toContain("The change, drawn on the live page");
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

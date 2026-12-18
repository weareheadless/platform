import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { first } from "@/lib/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The proposal page, as the owner receives it: the sketch of the change, the diff, the pull
 * request, and the one button that releases it — the site's own build, not a publish from here.
 */

vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));

vi.mock("@/components/refresh-while", () => ({
  RefreshWhile: ({ ms }: { ms?: number }) => React.createElement("span", { "data-refresh-while": String(ms ?? "") }),
}));

const state = vi.hoisted(() => ({ database: null as unknown as import("@/lib/d1").D1Database }));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

const LIVE = `<!doctype html><html><head><link rel="stylesheet" href="/_astro/site.css"><script>window.x=1</script></head>
<body><header><span class="brand__tag-part">Susi MacDonald</span></header></body></html>`;

beforeEach(() => {
  // The frame's own capability is signed with the session secret; the iframe URL carries it.
  process.env.SESSION_SECRET = "test-secret";
  vi.stubGlobal("fetch", async () => new Response(LIVE, { status: 200 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function render(
  proposal: Parameters<typeof import("@/lib/code-proposals").createProposal>[1],
  searchParams: Record<string, string> = {},
  site: { provider?: string; hosting?: string } = {},
) {
  const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, hosting) VALUES ('site-a', 'tenant-a', 'https://www.example.com', 'ready', ?, ?)")
    .run(site.provider ?? "emdash", site.hosting ?? "platform");
  state.database = database;
  const { createProposal } = await import("@/lib/code-proposals");
  const created = await createProposal(database, proposal);
  const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
  const element = await PreviewPage({
    params: Promise.resolve({ customerId: "tenant-a", proposalId: created.id }),
    searchParams: Promise.resolve(searchParams),
  });
  return renderToStaticMarkup(element);
}

const base = {
  site_id: "site-a",
  customer_id: "tenant-a",
  message: "Put the place on the name's line",
  branch: "webmaster/place",
  url: "https://github.com/owner/site/pull/7",
  pull_request: true,
  files: [{ path: "src/components/Header.astro", find: "<span>Susi MacDonald</span>", replace: "<span>Susi MacDonald · Riviera Maya</span>" }],
  author: null,
};

describe("the proposal page", () => {
  it("draws the change on the live page and says it is not live", async () => {
    const html = await render({
      ...base,
      preview: { html: [{ find: '<span class="brand__tag-part">Susi MacDonald</span>', replace: '<span class="brand__tag-part">Susi MacDonald · Riviera Maya</span>' }] },
    });
    expect(html).toContain("Ready to publish · not live");
    expect(html).toContain("Nothing on your site changes until this is released");
    // The sketch is the live page with the change applied. The page's own scripts stay (her hero
    // is a custom element), and the frame sandboxes them so they cannot reach the app.
    expect(html).toContain("Susi MacDonald · Riviera Maya");
    expect(html).toContain('sandbox="allow-scripts"');
  });

  it("refuses a change whose site belongs to another customer", async () => {
    const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    sqlite.prepare("INSERT INTO customers (id, name) VALUES ('tenant-b', 'Tenant B')").run();
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-b', 'tenant-b', 'https://other.example', 'ready')").run();
    state.database = database;
    const { createProposal } = await import("@/lib/code-proposals");
    const created = await createProposal(database, { ...base, site_id: "site-b", preview: null });
    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
    await expect(PreviewPage({
      params: Promise.resolve({ customerId: "tenant-a", proposalId: created.id }),
      searchParams: Promise.resolve({}),
    })).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  });

  it("shows the change itself and one way out to the pull request", async () => {
    const html = await render({ ...base, preview: null });
    expect(html).toContain("src/components/Header.astro");
    expect(html).toContain("Susi MacDonald · Riviera Maya");
    expect(html).toContain("https://github.com/owner/site/pull/7");
    expect(html).toContain("Open the pull request");
    expect(html).toContain("This change came without a sketch");
  });

  it("shows a change that lives only in the working copy, and offers no release", async () => {
    const html = await render({
      ...base,
      branch: "",
      url: "",
      pull_request: false,
      preview: { css: ".brand__tag { width: 0 !important; }" },
    });
    expect(html).toContain("In your workspace · not live");
    expect(html).toContain("drawn on the page it serves today");
    expect(html).not.toContain("Publish this revision");
    expect(html).toContain("has not been staged");
    // The rule the change sets is on the page: the working copy is drawn, not described.
    expect(html).toContain("width: 0 !important");
  });

  it("offers the release, and says the build is what publishes it", async () => {
    const html = await render({ ...base, preview: null });
    expect(html).toContain("Publish this revision");
    expect(html).toContain("takes a few minutes");
  });

  it("shows a released change as live, with the run's own link", async () => {
    await render({ ...base, preview: null });
    const database = state.database;
    await database
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, state, run_url, created_at, finished_at) VALUES ('r1', 'site-a', (SELECT id FROM code_proposals LIMIT 1), 'owner/site', 'webmaster/place', 'succeeded', 'https://github.com/run/9', '2026-12-10T14:01:00Z', '2026-12-10T14:02:00Z')",
      )
      .run();
    const { first } = await import("@/lib/db");
    const row = await first<{ id: string }>(database.prepare("SELECT id FROM code_proposals LIMIT 1"));
    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
    const element = await PreviewPage({
      params: Promise.resolve({ customerId: "tenant-a", proposalId: row!.id }),
      searchParams: Promise.resolve({}),
    });
    const shown = renderToStaticMarkup(element);
    expect(shown).toContain("Live now");
    expect(shown).toContain("https://github.com/run/9");
    expect(shown).not.toContain("Publish this revision");
  });

  it("offers rollback on a live platform release only when the earlier release is a container release from the site repository", async () => {
    await render({ ...base, preview: null });
    const database = state.database;
    await database.prepare("UPDATE sites SET provider = 'emdash', hosting = 'platform', code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const row = await first<{ id: string }>(database.prepare("SELECT id FROM code_proposals LIMIT 1"));
    await database
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('r-live', 'site-a', ?, 'owner/site', 'main', ?, 'succeeded', '2026-12-10T14:01:00Z', '2026-12-10T14:02:00Z', 'release', 'container')",
      )
      .bind(row!.id, "1".repeat(40))
      .run();
    await database
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind, source) VALUES ('r-old', 'site-a', NULL, 'owner/site', 'main', ?, 'succeeded', '2026-12-09T10:00:00Z', '2026-12-09T10:02:00Z', 'release', 'container')",
      )
      .bind("2".repeat(40))
      .run();
    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
    const shown = renderToStaticMarkup(
      await PreviewPage({
        params: Promise.resolve({ customerId: "tenant-a", proposalId: row!.id }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(shown).toContain("Roll back to the release from");

    // A legacy workflow row is not offered as a platform rollback target.
    await database.prepare("UPDATE site_releases SET source = 'legacy' WHERE id = 'r-old'").run();
    const refused = renderToStaticMarkup(
      await PreviewPage({
        params: Promise.resolve({ customerId: "tenant-a", proposalId: row!.id }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(refused).not.toContain("Roll back to the release from");
  });

  it("admits when the site cannot be reached instead of drawing nothing", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    const html = await render({ ...base, preview: { html: [{ find: "<span>Susi MacDonald</span>", replace: "x" }] } });
    expect(html).toContain("could not be reached");
  });

  /**
   * The frame's route, in the form the frame reads it.
   *
   * A page whose slug holds a slash is served by the site at `/about%2Fteam` — one segment, not two.
   * The iframe URL carries the route as an encoded path (lib/preview-route.ts), escaped once as a
   * query value so the query parser does not consume the route's own `%2F`. The frame decodes that
   * outer layer and hands the runtime the canonical encoded path, so the one segment stays one.
   */
  it("hands the frame the route as encoded text, so an encoded slash stays one segment", async () => {
    /* The workspace's own shape of a revision, as the frame's document is prepared from it. */
    const revision = {
      identity: "rev-1a2b3c4d5e6f7a8b",
      state: "prepared",
      base_commit: "db6e9511475f4061130c57ca453a1ae959652e14",
      manifest: [],
      manifest_total: 0,
    } as unknown as import("@/lib/preview-revision").PreviewRevision;

    const live = vi.fn(async () => new Response(LIVE));
    vi.stubGlobal("fetch", live);
    const encoded = await render({ ...base, revision, preview: { html: [{ find: "old", replace: "new" }] } }, { path: "/about%2Fteam" });
    expect(live).not.toHaveBeenCalled();
    // Canonical encoded path once, then escaped once more as the outer query value.
    expect(encoded).toContain("path=%2Fabout%252Fteam");
    expect(encoded).not.toContain("%25252F");

    // A route that really is two segments crosses as itself, with its slashes as separators.
    const plain = await render({ ...base, preview: null, revision }, { path: "/about/team" });
    expect(plain).toContain("path=%2Fabout%2Fteam");
    expect(plain).not.toContain("%252F");
  });

  /**
   * The frame's content key is the dashboard's own read, never a value from the browser.
   *
   * The frame route no longer takes a digest from its own URL as authority (a stale one must not
   * rewrite a frozen review), and the page is where a query value would otherwise enter: `c` is
   * written from the workspace read this server did, so a `c` on the *page's* URL is not carried
   * into the frame at all.
   */
  it("takes no frame digest from the page's own URL", async () => {
    const revision = {
      identity: "rev-1a2b3c4d5e6f7a8b",
      state: "prepared",
      base_commit: "db6e9511475f4061130c57ca453a1ae959652e14",
      manifest: [],
      manifest_total: 0,
    } as unknown as import("@/lib/preview-revision").PreviewRevision;

    // No workspace row here, so this server read has no digest to carry.
    const html = await render({ ...base, preview: null, revision }, { c: "f".repeat(64) });

    expect(html).not.toContain("f".repeat(64));
    expect(html).not.toContain("&c=");
  });

  it("shows the preview data refresh control only for a worker-hosted site", async () => {
    const platform = await render({ ...base, preview: null });
    expect(platform).not.toContain("Refresh preview data");

    const worker = await render({ ...base, preview: null }, {}, { provider: "worker", hosting: "worker" });
    expect(worker).toContain("Refresh preview data");
    expect(worker).toContain("Nothing on your live site changes");

    const refreshed = await render({ ...base, preview: null }, { refreshed: "1" }, { provider: "worker", hosting: "worker" });
    expect(refreshed).toContain("Preview data refreshed");
  });

  it("refreshes while its publish operation is running, then shows the live result without ?r=", async () => {
    await render({ ...base, preview: null });
    const database = state.database;
    const row = await first<{ id: string }>(database.prepare("SELECT id FROM code_proposals LIMIT 1"));
    await database
      .prepare(
        "INSERT INTO publish_operations (id, site_id, customer_id, kind, proposal_id, status, steps_json, error, created_at) VALUES ('op-1', 'site-a', 'tenant-a', 'publish', ?1, 'running', '[]', NULL, '2026-12-15T10:00:00Z')",
      )
      .bind(row!.id)
      .run();
    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
    const loading = () =>
      PreviewPage({
        params: Promise.resolve({ customerId: "tenant-a", proposalId: row!.id }),
        searchParams: Promise.resolve({}),
      });

    const running = renderToStaticMarkup(await loading());
    expect(running).toContain("Publishing now. The result will land here and in the conversation when it finishes.");
    expect(running).toContain('data-refresh-while="5000"');
    expect(running).not.toContain("See it live");

    await database
      .prepare("UPDATE publish_operations SET status = 'succeeded', finished_at = '2026-12-15T10:02:00Z' WHERE id = 'op-1'")
      .run();
    await database
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, run_url, created_at, finished_at) VALUES ('r-done', 'site-a', ?1, 'owner/site', 'main', 'abc', 'succeeded', 'https://github.com/run/1', '2026-12-15T10:00:00Z', '2026-12-15T10:02:00Z')",
      )
      .bind(row!.id)
      .run();

    const done = renderToStaticMarkup(await loading());
    expect(done).toContain("Live now");
    expect(done).toContain("See it live");
    expect(done).not.toContain("Publishing now. The result will land here and in the conversation when it finishes.");
    expect(done).not.toContain("data-refresh-while");
  });

  it("refreshes a named review with ?r= and shows its result when the operation finishes", async () => {
    await render({ ...base, preview: null });
    const database = state.database;
    const row = await first<{ id: string }>(database.prepare("SELECT id FROM code_proposals LIMIT 1"));
    await database
      .prepare(
        `INSERT INTO site_reviews (id, site_id, customer_id, status, message, proposal_id, source_json,
           content_contract, content_digest, content_text, created_at, frozen_at)
         VALUES ('review-1', 'site-a', 'tenant-a', 'publishing', 'Put the place on the name line', ?1, NULL, 'content-v1', '', '{}', '2026-12-15T09:59:00Z', '2026-12-15T09:59:00Z')`,
      )
      .bind(row!.id)
      .run();
    await database
      .prepare(
        "INSERT INTO publish_operations (id, site_id, customer_id, kind, review_id, proposal_id, status, steps_json, error, created_at) VALUES ('op-2', 'site-a', 'tenant-a', 'publish', 'review-1', ?1, 'running', '[]', NULL, '2026-12-15T10:00:00Z')",
      )
      .bind(row!.id)
      .run();
    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
    const loading = () =>
      PreviewPage({
        params: Promise.resolve({ customerId: "tenant-a", proposalId: row!.id }),
        searchParams: Promise.resolve({ r: "review-1" }),
      });

    const running = renderToStaticMarkup(await loading());
    expect(running).toContain('data-refresh-while="5000"');
    expect(running).toContain("Publishing now. The result will land here and in the conversation when it finishes.");

    await database
      .prepare("UPDATE publish_operations SET status = 'succeeded', finished_at = '2026-12-15T10:02:00Z' WHERE id = 'op-2'")
      .run();
    await database
      .prepare("UPDATE site_reviews SET status = 'published', finished_at = '2026-12-15T10:02:00Z' WHERE id = 'review-1'")
      .run();
    await database
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, run_url, created_at, finished_at) VALUES ('r-done-2', 'site-a', ?1, 'owner/site', 'main', 'abc', 'succeeded', 'https://github.com/run/2', '2026-12-15T10:00:00Z', '2026-12-15T10:02:00Z')",
      )
      .bind(row!.id)
      .run();

    const done = renderToStaticMarkup(await loading());
    expect(done).toContain("Live now");
    expect(done).toContain("See it live");
    expect(done).not.toContain("Publishing now. The result will land here and in the conversation when it finishes.");
    expect(done).not.toContain("data-refresh-while");
  });

});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The design window draws the owner's working copy.
 *
 * The turn edits a repository; the owner looks at the page her host builds from it. Nothing used
 * to record the edit, so the frame drew the live site while the answer said the change was done —
 * "she says this, but the preview hasn't changed". These are the two questions that decide it:
 * does the design window pick the change up, and does its frame carry the rule the change sets.
 */

const state = vi.hoisted(() => ({ database: null as unknown as import("@/lib/d1").D1Database }));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

const LIVE = `<!doctype html><html><head><link rel="stylesheet" href="/_astro/site.css"></head>
<body><header><span class="brand__name">Susi MacDonald</span><span class="brand__tag">Riviera Maya</span></header></body></html>`;

beforeEach(async () => {
  process.env.SESSION_SECRET = "test-secret";
  vi.stubGlobal("fetch", async () => new Response(LIVE, { status: 200 }));
  const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://www.example.com', 'ready')")
    .run();
  state.database = database;
});

afterEach(() => vi.unstubAllGlobals());

const workingCopy = {
  site_id: "site-a",
  customer_id: "tenant-a",
  message: "it needs to stay the same width as susimacdonald",
 /** Nothing was committed or pushed: the change is the working copy. */
  branch: "",
  url: "",
  pull_request: false,
  files: [{ path: "src/components/Header.astro", find: "", replace: "-    gap: 14px;\n+    gap: 12px;" }],
  preview: {
    css: "/* src/components/Header.astro */\n.brand__tag { display: grid !important; width: 0 !important; min-width: 100% !important; }",
    html: [],
  },
  author: null,
};

describe("the working copy in the design window", () => {
  it("is the change the frame opens on", async () => {
    const { createProposal, latestProposal, latestWorkspaceProposal } = await import("@/lib/code-proposals");
    const created = await createProposal(state.database, workingCopy);
    const shown = await latestProposal(state.database, "tenant-a");
    expect(shown?.id).toBe(created.id);
    expect(shown?.branch).toBe("");
    expect(await latestWorkspaceProposal(state.database, "site-a").then((row) => row?.id)).toBe(created.id);
  });

  it("draws the rule the working copy sets on the page the site serves", async () => {
    const { createProposal } = await import("@/lib/code-proposals");
    const created = await createProposal(state.database, workingCopy);
    const { frameToken } = await import("@/lib/preview-frame-token");
    const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/frame/route");
    const token = await frameToken("tenant-a", created.id);
    const answer = await GET(new Request(`https://app.test/c/tenant-a/preview/${created.id}/frame?k=${token}`), {
      params: Promise.resolve({ customerId: "tenant-a", proposalId: created.id }),
    });
    expect(answer.status).toBe(200);
    const html = await answer.text();
    // The page underneath is the live one, and the change is on it.
    expect(html).toContain("Susi MacDonald");
    expect(html).toContain("width: 0 !important");
  });
});

describe("recording what a turn left behind", () => {
  it("keeps one row for one working copy, and names it with the owner's request", async () => {
    const { recordWorkingCopy } = await import("@/lib/webmaster");
    const site = { id: "site-a", customer_id: "tenant-a", url: "https://www.example.com" } as unknown as Parameters<typeof recordWorkingCopy>[1];
    const working = {
      dirty: true,
      files: ["src/components/Header.astro"],
      diff: "- gap: 14px;\n+ gap: 12px;",
      patch: { css: ".brand { gap: 12px !important; }", html: [] },
    };
    await recordWorkingCopy(state.database, site, "make the gap 12", "Done.", working, "owner");
    await recordWorkingCopy(state.database, site, "does it look right?", "It looks right.", working, "owner");
    const { all } = await import("@/lib/db");
    const rows = await all<{ message: string; branch: string }>(
      state.database.prepare("SELECT message, branch FROM code_proposals ORDER BY created_at"),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.message).toBe("make the gap 12");
    expect(rows[0]!.branch).toBe("");
  });
});

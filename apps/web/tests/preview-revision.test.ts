import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One real, immutable preview revision, seen from the dashboard's side.
 *
 * What the owner's window draws is the site's own source, prepared as one revision by the
 * workspace and served by the site's own runtime — not the live page with a patch on it. Three
 * things have to hold, and each is a thing the owner reported broken:
 *
 * - the frame's document *is* the revision (the live page is never fetched for it),
 * - the revision's identity is in the answer, so the window and the assistant's picture of the
 *   same URL can be shown to be one revision rather than assumed to be,
 * - and when no revision can be served, the approximation is what is drawn, labelled as one and
 *   never verified.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  calls: [] as string[],
  workspace: null as null | (() => Response | Promise<Response>),
  /** What the workspace says about the revision's content, until it is restored. */
  reviewContent: "present" as "present" | "missing" | "refused" | "unconfirmed",
  /** The digest of the stored review content the test froze for its proposal. */
  contentDigest: null as string | null,
  /** Every content POST, in order, so a second draw can be shown to make none. */
  writes: [] as { method: string; url: string; body: string | null }[],
  /** The exact stored review id frozen for each proposal/change, keyed by that id. */
  reviewIds: {} as Record<string, string>,
  /** The review host KV map written through the Cloudflare API by `prepareReviewHost`. */
  kv: new Map<string, string>(),
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

const IDENTITY = "rev-1a2b3c4d5e6f7a8b";
const LIVE = `<!doctype html><html><head><link rel="stylesheet" href="/_astro/site.css"></head>
<body><header><span class="brand__name">Susi MacDonald</span></header><p>the live page</p></body></html>`;

const REVISION_DOCUMENT = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="preview-revision" content="${IDENTITY}"><meta name="preview-route" content="/">
<link rel="stylesheet" href="/v1/workspace/live/src/Header.astro?astro&type=style&lang.css">
</head><body><header><img class="brand__mark" src="/v1/workspace/live/brand/lotus-128.webp" srcset="/v1/workspace/live/brand/lotus-128.webp 2x, /v1/workspace/live/brand/lotus-192.webp 3x" alt=""><span class="brand__name">Susi MacDonald</span></header><p>the revision</p>
<script type="module" src="/v1/workspace/live/src/scripts/city-walk.js"></script></body></html>`;

beforeEach(async () => {
  process.env.SESSION_SECRET = "test-secret";
  process.env.CLOUDFLARE_ACCOUNT_ID = "a".repeat(32);
  process.env.CLOUDFLARE_SITES_TOKEN = "sites-token";
  state.calls = [];
  state.workspace = null;
  state.reviewContent = "present";
  state.contentDigest = null;
  state.writes = [];
  state.reviewIds = {};
  state.kv.clear();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    state.calls.push(url);
    if (url.startsWith("https://api.cloudflare.com/")) {
      const parsed = new URL(url);
      const method = (init?.method ?? "GET").toUpperCase();
      const key = decodeURIComponent((parsed.pathname.split("/values/")[1] ?? "").replace(/^.*?\/values\//, ""));
      if (method === "GET") {
        const value = state.kv.get(key);
        return value === undefined
          ? new Response("not found", { status: 404 })
          : new Response(value, { status: 200, headers: { "content-type": "text/plain" } });
      }
      if (method === "PUT") {
        state.kv.set(key, typeof init?.body === "string" ? init.body : "");
        return new Response(JSON.stringify({ success: true, result: null }), { status: 200 });
      }
      if (method === "DELETE") {
        state.kv.delete(key);
        return new Response(JSON.stringify({ success: true, result: null }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }
    if (url.startsWith("https://workspace.test/")) {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/prepare") && (init?.method ?? "GET") === "POST") {
        return new Response(
          JSON.stringify({ identity: IDENTITY, state: "prepared", base_commit: "db6e9511475f4061130c57ca453a1ae959652e14", server_started: false }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      /* A preview read only restores stored content: GET reports what the workspace holds, POST
         receives the stored bytes when it holds nothing (or another digest). */
      if (parsed.pathname.endsWith("/review-content")) {
        const method = init?.method ?? "GET";
        const headers = { "content-type": "application/json" };
        if (method === "POST") {
          state.writes.push({ method, url, body: typeof init?.body === "string" ? init.body : null });
          if (state.reviewContent === "refused") {
            return new Response(JSON.stringify({ error: "the content store is unavailable" }), { status: 500, headers });
          }
          if (state.reviewContent === "unconfirmed") {
            return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
          }
          state.reviewContent = "present";
          const saved = typeof init?.body === "string" ? (JSON.parse(init.body) as { digest?: string }).digest : null;
          if (typeof saved === "string") state.contentDigest = saved;
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
        }
        if (state.reviewContent === "missing" || state.reviewContent === "unconfirmed") {
          return new Response(JSON.stringify({ error: "this revision has no review content yet" }), { status: 404, headers });
        }
        if (state.reviewContent === "refused") {
          return new Response(JSON.stringify({ error: "the content store is unavailable" }), { status: 500, headers });
        }
        return new Response(
          JSON.stringify({ identity: IDENTITY, digest: state.contentDigest, bytes: 2_048, prepared_at: "2026-12-13T00:00:00Z" }),
          { status: 200, headers },
        );
      }
      if (state.workspace) return await state.workspace();
      return new Response(REVISION_DOCUMENT, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-preview-revision": IDENTITY,
          "x-preview-state": "live",
          "x-preview-mount": "/v1/workspace/live",
        },
      });
    }
    return new Response(LIVE, { status: 200 });
  });
  const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://www.example.com', 'ready')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  state.database = database;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_SITES_TOKEN;
});

const revision = {
  identity: IDENTITY,
  state: "prepared" as const,
  base_commit: "db6e9511475f4061130c57ca453a1ae959652e14",
  manifest: [{ path: "src/components/Header.astro", change: "modified" }],
  manifest_total: 1,
};

async function change(input: Record<string, unknown>) {
  const { createProposal } = await import("@/lib/code-proposals");
  const created = await createProposal(state.database, {
    site_id: "site-a",
    customer_id: "tenant-a",
    message: "Make the header narrower",
    branch: "",
    url: "",
    pull_request: false,
    files: [{ path: "src/components/Header.astro", find: "", replace: "- gap: 14px" }],
    preview: null,
    author: "owner",
    ...input,
  } as Parameters<typeof createProposal>[1]);
  const revisionInput = input.revision as { identity?: string; base_commit?: string } | undefined;
  if (revisionInput?.identity) {
    const { readSiteById } = await import("@/lib/sites");
    const { freezeReview } = await import("@/lib/site-reviews");
    const site = await readSiteById(state.database, created.site_id);
    if (site) {
      const review = await freezeReview(state.database, site, {
        message: created.message,
        proposalId: created.id,
        identity: revisionInput.identity,
        baseCommit: revisionInput.base_commit ?? null,
        author: created.author,
        content: {
          contract: "content-v1",
          digest: "",
          body: { settings: { title: "Fixture Site" }, menus: {}, entries: {} },
        },
      });
      state.contentDigest = review.content_digest;
      state.reviewIds[created.id] = review.id;
    }
  }
  return created;
}

async function frame(proposalId: string, query = ""): Promise<Response> {
  const { frameToken } = await import("@/lib/preview-frame-token");
  const reviewId = state.reviewIds[proposalId] ?? null;
  const token = await frameToken("tenant-a", proposalId, reviewId);
  const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/frame/route");
  return GET(
    new Request(`https://app.test/c/tenant-a/preview/${proposalId}/frame?k=${token}${reviewId ? `&r=${reviewId}` : ""}${query}`),
    { params: Promise.resolve({ customerId: "tenant-a", proposalId }) },
  );
}

describe("a revision as the dashboard reads it", () => {
  it("reads the workspace's own shape, and refuses anything without an identity", async () => {
    const { readRevision } = await import("@/lib/preview-revision");
    const read = readRevision(revision);
    expect(read?.identity).toBe(IDENTITY);
    expect(read?.state).toBe("prepared");
    expect(read?.baseCommit).toBe(revision.base_commit);
    expect(read?.manifest).toEqual([{ path: "src/components/Header.astro", change: "modified" }]);
    // A sketch, an empty object, a string and a revision without a name are not revisions.
    expect(readRevision({ css: "h1{}", html: [] })).toBeNull();
    expect(readRevision({})).toBeNull();
    expect(readRevision("rev-1")).toBeNull();
    expect(readRevision({ state: "prepared" })).toBeNull();
    // An unfamiliar state is not dressed up as a known one.
    expect(readRevision({ ...revision, state: "whatever" })?.state).toBe("absent");
  });

  it("says what is happening when the revision is not ready, and never that it is verified", async () => {
    const { APPROXIMATION_LABEL, stateNote } = await import("@/lib/preview-revision");
    expect(stateNote({ ...revision, state: "preparing", baseCommit: null, manifest: [], manifestTotal: 0, error: null, preparedAt: null })).toContain(
      "Preparing",
    );
    expect(
      stateNote({ ...revision, state: "failed", baseCommit: null, manifest: [], manifestTotal: 0, error: "the build tool refused it", preparedAt: null }),
    ).toContain("the build tool refused it");
    expect(stateNote({ ...revision, baseCommit: null, manifest: [], manifestTotal: 0, error: null, preparedAt: null })).toBeNull();
    expect(APPROXIMATION_LABEL).toContain("not a build");
    expect(APPROXIMATION_LABEL).toContain("not verified");
  });
});

describe("the prepared-revision lane is retired", () => {
  it("fails closed for a stored prepared revision that has no staged build, asking neither the workspace nor the live site", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });
    state.calls = [];

    const answer = await frame(proposal.id);
    const html = await answer.text();

    expect(answer.status).toBe(409);
    expect(html).toContain("no staged build");
    expect(html).not.toContain("This is an approximation");
    expect(state.calls.filter((url) => url.startsWith("https://workspace.test/") || url.startsWith("https://www.example.com"))).toEqual([]);
  });

  it("keeps the labelled sketch for a legacy change with no stored review, without asking the workspace's live server", async () => {
    const proposal = await change({
      revision: revision as unknown as undefined,
      preview: { css: ".brand__name { letter-spacing: 2px !important; }" },
    });
    await state.database.prepare("DELETE FROM site_reviews WHERE proposal_id = ?1").bind(proposal.id).run();
    delete state.reviewIds[proposal.id];
    state.calls = [];

    const answer = await frame(proposal.id);
    const html = await answer.text();

    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-source")).toBe("approximation");
    expect(html).toContain("This is an approximation");
    expect(state.calls.filter((url) => url.startsWith("https://workspace.test/"))).toEqual([]);
  });

  it("refuses a stored review's asset request instead of proxying the workspace or live site", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });
    state.calls = [];
    const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route");

    const answer = await GET(
      new Request(`https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/main.js?r=${state.reviewIds[proposal.id]}`),
      { params: Promise.resolve({ customerId: "tenant-a", proposalId: proposal.id, path: ["src", "main.js"] }) },
    );

    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("served from its own host");
    expect(state.calls.filter((url) => url.startsWith("https://workspace.test/") || url.startsWith("https://www.example.com"))).toEqual([]);
  });
});

/**
 * The backstop: a preview read restores stored review content and never recaptures live data.
 *
 * The frame is the one place every draw passes through — the window, a reload, a route click, the
 * assistant's own picture. It restores the content stored with the proposal's durable review when
 * the workspace lacks that digest; a change with no revision is never asked about; and a failure
 * here is a log line, never an error page in place of the frame.
 *
 * The frame URL carries a content digest (`c`), but it was put there by a page and arrives from a
 * browser, so it is a cache key: a stale or invented one may not write, rewrite, clear or change
 * what is served.
 */
describe("the content of the revision the frame draws", () => {
  it("fails closed for reviewed content whose restore is refused, without writing the workspace or drawing live", async () => {
    state.reviewContent = "refused";
    const proposal = await change({
      revision: revision as unknown as undefined,
      preview: { css: ".brand__name { letter-spacing: 2px !important; }" },
    });
    state.calls = [];

    const answer = await frame(proposal.id);
    const html = await answer.text();

    expect(answer.status).toBe(409);
    expect(answer.headers.get("x-preview-source")).toBeNull();
    expect(html).toContain("no staged build");
    expect(html).not.toContain("This is an approximation");
    expect(state.writes).toEqual([]);
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);
  });

  it("never asks about content for a change that has no revision", async () => {
    const proposal = await change({ preview: { css: ".brand__name { letter-spacing: 2px !important; }" } });

    const answer = await frame(proposal.id);

    expect(answer.headers.get("x-preview-source")).toBe("approximation");
    expect(state.calls.filter((url) => url.includes("/review-content"))).toEqual([]);
  });

  it("rejects a stale browser digest before any workspace or live read", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });
    state.calls = [];
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    /* `c` came from the browser: an old but well-formed digest from another review of this same
       source is stale and is refused rather than ignored or allowed to decide what is drawn. */
    const stale = "d".repeat(64);
    const answer = await frame(proposal.id, `&c=${stale}`);
    const html = await answer.text();

    expect(answer.status).toBe(409);
    expect(html).toContain("This preview is out of date.");
    expect(answer.headers.get("x-preview-content")).toBeNull();
    expect(state.writes).toEqual([]);
    expect(state.calls).toEqual([]);
    expect(warned.mock.calls.map((call) => call.map(String).join(" ")).some((text) => text.includes("stale digest"))).toBe(true);
    warned.mockRestore();
  });

  it("rejects a malformed browser digest before any write or upstream fetch", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });
    state.calls = [];
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

    const answer = await frame(proposal.id, "&c=junk");

    expect(answer.status).toBe(409);
    expect(state.writes).toEqual([]);
    expect(state.calls).toEqual([]);
    const line = warned.mock.calls.map((call) => call.map(String).join(" ")).find((text) => text.includes("not a digest"));
    expect(line).toContain(proposal.id);
    warned.mockRestore();
  });

  it("refuses to draw a change whose site is not this customer's", async () => {
    // A customer row for the other owner, so the foreign site is a real site and not a missing one.
    await state.database.prepare("INSERT INTO customers (id, name) VALUES (?, ?)").bind("tenant-b", "Tenant B").run();
    await state.database
      .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)")
      .bind("site-b", "tenant-b", "https://b.example.com", "ready")
      .run();
    const proposal = await change({ site_id: "site-b" });

    const answer = await frame(proposal.id);

    expect(answer.status).toBe(404);
    // The change's own site is what decides: no content was frozen and no workspace asked.
    expect(state.calls.filter((url) => url.startsWith("https://workspace.test/"))).toEqual([]);
  });
});

describe("a held content change with a durable review", () => {
  it("keeps the sketch path without a review, and draws a content review over the stored live front with its held content", async () => {
    const { createPending } = await import("@/lib/site-pending");
    const { freezeReview } = await import("@/lib/site-reviews");
    const { readChange } = await import("@/lib/change-view");
    const { readSiteById } = await import("@/lib/sites");
    const site = (await readSiteById(state.database, "site-a"))!;
    const held = await createPending(
      state.database,
      site,
      "Extend the spring offer",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "owner",
    );
    // No stored review yet: the pending change has no revision, exactly as before.
    expect((await readChange(state.database, held.id))?.revision).toBeNull();

    const review = await freezeReview(state.database, site, {
      message: held.message,
      changeId: held.id,
      identity: IDENTITY,
      baseCommit: "abc123",
      author: "owner",
      calls: held.calls,
      content: {
        contract: "content-v1",
        digest: "",
        body: { settings: { title: "Fixture Site" }, menus: {}, entries: { pages: [{ id: "home", data: { title: "Spring offers" } }] } },
      },
    });
    state.reviewIds[held.id] = review.id;
    const shown = await readChange(state.database, held.id, review);
    expect(shown?.revision?.identity).toBe(IDENTITY);

    /* A content-only review draws the site's current stored live front with its own held
       content: the workspace prepares the working-copy snapshot, restores the content selected
       by this review id, and the frame redirects to the review host. The live site is never
       fetched and the workspace builds no code. */
    state.reviewContent = "missing";
    state.writes = [];
    state.calls = [];
    const answer = await frame(held.id);
    expect(answer.status).toBe(307);
    const location = answer.headers.get("location") ?? "";
    expect(location).toMatch(/^https:\/\/r[a-z2-7]{16}\.weareheadless\.site\//);
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0]!.url).toContain(`/revision/${IDENTITY}/review-content?review=${review.id}`);
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);
    const label = location.split(".")[0]!.replace(/^https:\/\//, "");
    expect(state.kv.get(`${label}.weareheadless.site`)).toBe(`review:site-a:${IDENTITY}:${review.id}`);
  });
});

describe("a superseded review", () => {
  it("is rejected with 409 and a replaced message, and asks neither the workspace nor the live site", async () => {
    const first = await change({ revision: revision as unknown as undefined });
    const second = await change({ revision: { ...revision, identity: "rev-fedcba9876543210" } as unknown as undefined });
    state.calls = [];

    const answer = await frame(first.id);
    const html = await answer.text();

    expect(answer.status).toBe(409);
    expect(answer.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(html).toContain("This review has been replaced by a newer change.");
    expect(html).toContain("Reload the workspace to see what is waiting now.");
    expect(state.calls.filter((url) => url.startsWith("https://workspace.test/"))).toEqual([]);
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);

    // The newer review is still a prepared revision with no staged build: it fails closed too.
    state.calls = [];
    const newer = await frame(second.id);
    expect(newer.status).toBe(409);
    expect(await newer.text()).toContain("no staged build");
    expect(state.calls.filter((url) => url.startsWith("https://workspace.test/") || url.startsWith("https://www.example.com"))).toEqual([]);
  });

  it("leaves a legacy change with no stored review row on the sketch path", async () => {
    const { createPending } = await import("@/lib/site-pending");
    const { readSiteById } = await import("@/lib/sites");
    const site = (await readSiteById(state.database, "site-a"))!;
    const held = await createPending(
      state.database,
      site,
      "Extend the spring offer",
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
    state.calls = [];

    const answer = await frame(held.id);

    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-source")).toBe("approximation");
    expect(state.calls.filter((url) => url.startsWith("https://workspace.test/"))).toEqual([]);
  });
});

describe("the labelled approximation", () => {
  it("is drawn for a legacy change with no stored review when the workspace cannot answer, and says it is not verified", async () => {
    state.workspace = () => {
      throw new Error("connection refused");
    };
    const proposal = await change({
      revision: revision as unknown as undefined,
      preview: { html: [{ find: "<span class=\"brand__name\">Susi MacDonald</span>", replace: "<span class=\"brand__name\">Susi M.</span>" }] },
    });
    /* A legacy proposal whose revision was never frozen has no stored review to bind; its old
       labelled sketch route is preserved. */
    await state.database.prepare("DELETE FROM site_reviews WHERE proposal_id = ?1").bind(proposal.id).run();
    delete state.reviewIds[proposal.id];
    const answer = await frame(proposal.id);
    const html = await answer.text();

    expect(answer.headers.get("x-preview-source")).toBe("approximation");
    expect(answer.headers.get("x-preview-verified")).toBe("false");
    expect(answer.headers.get("x-preview-publish-ready")).toBe("false");
    // Labelled in the document, in the viewer's own words.
    expect(html).toContain("This is an approximation");
    expect(html).toContain("not verified and it cannot be released");
    // And it is still the approximation it claims to be: the live page with the change applied.
    expect(html).toContain("Susi M.");
    expect(html).toContain("the live page");
  });

  it("never stands in for a reviewed revision with no staged build, even when the workspace is unconfigured", async () => {
    await state.database.prepare("DELETE FROM site_agents").run();
    const proposal = await change({
      revision: revision as unknown as undefined,
      preview: { css: ".brand__name { letter-spacing: 2px !important; }" },
    });
    state.calls = [];
    const answer = await frame(proposal.id);
    const html = await answer.text();
    expect(answer.status).toBe(409);
    expect(answer.headers.get("x-preview-source")).toBeNull();
    expect(html).toContain("no staged build");
    expect(html).not.toContain("letter-spacing: 2px !important");
    expect(html).not.toContain("This is an approximation");
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);
  });
});

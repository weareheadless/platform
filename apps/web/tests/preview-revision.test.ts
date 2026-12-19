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
  state.calls = [];
  state.workspace = null;
  state.reviewContent = "present";
  state.contentDigest = null;
  state.writes = [];
  state.reviewIds = {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    state.calls.push(url);
    if (url.startsWith("https://workspace.test/")) {
      /* A preview read only restores stored content: GET reports what the workspace holds, POST
         receives the stored bytes when it holds nothing (or another digest). */
      if (url.endsWith("/review-content")) {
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

afterEach(() => vi.unstubAllGlobals());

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

describe("the frame draws the prepared revision", () => {
  it("serves the revision's own document, not the live page, and names the revision", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });
    const answer = await frame(proposal.id);
    const html = await answer.text();

    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-revision")).toBe(IDENTITY);
    expect(answer.headers.get("x-preview-source")).toBe("live");
    // The document is the revision's own: the workspace wrote the identity into it.
    expect(html).toContain(`content="${IDENTITY}"`);
    expect(html).toContain("the revision");
    expect(html).not.toContain("the live page");
    // The revision's files come through this change's asset proxy, on our own origin, carrying
    // the exact stored review id so the asset proxy binds the same review.
    const reviewId = state.reviewIds[proposal.id]!;
    expect(reviewId).toBeTruthy();
    expect(html).toContain(`src="https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/scripts/city-walk.js?r=${reviewId}"`);
    expect(html).toContain(
      `href="https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/Header.astro?astro&type=style&lang.css&r=${reviewId}"`,
    );
    /* Both candidates, not just src: a browser given a srcset never asks for src, so a candidate
       left on the site's mount would be fetched from the dashboard's own root and 404. */
    expect(html).toContain(
      `srcset="https://app.test/c/tenant-a/preview/${proposal.id}/asset/brand/lotus-128.webp?r=${reviewId} 2x, https://app.test/c/tenant-a/preview/${proposal.id}/asset/brand/lotus-192.webp?r=${reviewId} 3x"`,
    );
    // The live site was never asked for anything.
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);
    // The workspace was asked what content this revision has, and then for the revision itself,
    // with the tenant's own credential — the content question first, because it is the cheap one.
    expect(state.calls.filter((url) => url.startsWith("https://workspace.test/"))).toEqual([
      `https://workspace.test/v1/workspace/revision/${IDENTITY}/review-content`,
      `https://workspace.test/v1/workspace/live/`,
    ]);
  });

  it("keeps assets on the proxy but sends internal links back through the frame route", async () => {
    const mount = `/v1/workspace/live`;
    state.workspace = () =>
      new Response(
        `<!doctype html><html><head><meta name="preview-revision" content="${IDENTITY}"></head><body>` +
          `<a href="${mount}/products">Products</a>` +
          `<a href="${mount}/about%2Fteam">Team</a>` +
          `<a href="https://example.org/outside">Outside</a>` +
          `<a href="#main">Top</a>` +
          `<img src="${mount}/brand/lotus-128.webp"></body></html>`,
        {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "x-preview-revision": IDENTITY,
            "x-preview-state": "live",
            "x-preview-mount": mount,
          },
        },
      );
    const proposal = await change({ revision: revision as unknown as undefined });
    const answer = await frame(proposal.id);
    const html = await answer.text();
    const reviewId = state.reviewIds[proposal.id]!;
    expect(html).toContain(`href="/c/tenant-a/preview/${proposal.id}/frame?k=`);
    expect(html).toContain("&amp;path=%2Fproducts");
    expect(html).toContain("&amp;path=%2Fabout%252Fteam");
    expect(html).toContain('href="https://example.org/outside"');
    expect(html).toContain('href="#main"');
    expect(html).not.toContain(`/asset/products`);
    expect(html).toContain(`src="https://app.test/c/tenant-a/preview/${proposal.id}/asset/brand/lotus-128.webp?r=${reviewId}"`);
  });

  it("passes through a workspace still preparing, instead of the live page", async () => {
    state.workspace = () =>
      new Response(
        '<!doctype html><html><head><meta name="preview-revision" content="' + IDENTITY + '"><meta http-equiv="refresh" content="3"></head><body><b>Preparing your change</b></body></html>',
        {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "x-preview-revision": IDENTITY,
            "x-preview-state": "preparing",
            "x-preview-mount": `/v1/workspace/live`,
          },
        },
      );
    const proposal = await change({ revision: revision as unknown as undefined });
    const answer = await frame(proposal.id);
    const html = await answer.text();
    expect(answer.headers.get("x-preview-source")).toBe("state");
    expect(answer.headers.get("x-preview-state")).toBe("preparing");
    expect(html).toContain("Preparing your change");
    expect(html).not.toContain("the live page");
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);
  });

  it("shows a refresh-needed document, not the starting loop, when a worker snapshot is missing", async () => {
    state.workspace = () =>
      new Response(
        JSON.stringify({
          error: "The preview's D1 snapshot has not been refreshed yet. Refresh the preview data, then open /live again.",
          identity: "live",
          route: "/",
          state: "unavailable",
          code: "snapshot_missing",
          refresh: "/v1/workspace/d1/refresh",
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      );
    const proposal = await change({ revision: revision as unknown as undefined });
    const answer = await frame(proposal.id);
    const html = await answer.text();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-source")).toBe("snapshot-missing");
    expect(html).toContain("Refresh the preview data");
    expect(html).toContain("has not been refreshed yet");
    expect(html).not.toContain('http-equiv="refresh"');
    expect(state.calls.some((url) => url.includes("/wake"))).toBe(false);
  });

  it("says a failed preparation in the workspace's own words when a note comes with it", async () => {
    state.workspace = () =>
      new Response(`<!doctype html><html><head><meta name="preview-revision" content="${IDENTITY}"></head><body>the last good revision</body></html>`, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-preview-revision": IDENTITY,
          "x-preview-state": "live",
          "x-preview-mount": `/v1/workspace/live`,
          "x-preview-note": "The newest change is not ready, so this is the last good preview.",
        },
      });
    const proposal = await change({ revision: revision as unknown as undefined });
    const answer = await frame(proposal.id);
    expect(answer.headers.get("x-preview-note")).toContain("last good preview");
    expect(await answer.text()).toContain("the last good revision");
  });

  it("keeps the window still for one revision: the same URL and route are asked for again", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });
    await frame(proposal.id, "&path=/homes");
    await frame(proposal.id, "&path=/homes");
    expect(state.calls.filter((url) => url.includes("/v1/workspace/live"))).toEqual([
      `https://workspace.test/v1/workspace/live/homes`,
      `https://workspace.test/v1/workspace/live/homes`,
    ]);
  });
});

/**
 * The route the frame hands the runtime.
 *
 * The site serves one page at `/about%2Fteam`: a slug with a slash in it, which is one segment of
 * the path. The `path` query value carries an encoded path — see lib/preview-route.ts — so the
 * frame must put `%2F` into the runtime's URL as it stands. Decoding it first is what turned that
 * page into `/about/team` and made a real page 404 in a review.
 */
describe("the route the frame hands the runtime", () => {
  const asked = () => state.calls.filter((url) => url.includes("/v1/workspace/live"));

  it("forwards an encoded route as one encoded segment, not as two the runtime has to guess", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });

    await frame(proposal.id, "&path=/about%2Fteam");

    expect(asked()).toEqual([`https://workspace.test/v1/workspace/live/about%2Fteam`]);
    // Not the decoded path: the runtime would be asked for a page the site does not serve.
    expect(asked()).not.toContain(`https://workspace.test/v1/workspace/live/about/team`);
  });

  it("reads the query-escaped route value the frame URL transports", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });

    await frame(proposal.id, "&path=%2Fabout%252Fteam");

    expect(asked()).toEqual([`https://workspace.test/v1/workspace/live/about%2Fteam`]);
  });

  it("carries a query route through the outer encoding without losing its separators", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });

    await frame(proposal.id, "&path=%2Fproducts%3Fsort%3Dprice%2526x%253D1");

    expect(asked()).toEqual([`https://workspace.test/v1/workspace/live/products?sort=price&x=1`]);
  });

  it("still forwards a plain route as the path it is", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });

    await frame(proposal.id, "&path=/about/team");

    expect(asked()).toEqual([`https://workspace.test/v1/workspace/live/about/team`]);
  });

  it("never lets a route climb out of the revision's own prefix", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });

    await frame(proposal.id, "&path=/../../elsewhere");

    expect(asked()).toEqual([`https://workspace.test/v1/workspace/live/%2E%2E/%2E%2E/elsewhere`]);
  });

  it("reads the route back through the query transport Next normalized", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });

    // encodeRouteQuery sent the path through the outer query layer; a server that serializes the
    // query re-encodes the leading slash, and the frame decodes exactly that layer once.
    await frame(proposal.id, "&path=%2Fabout%252Fteam");

    expect(asked()).toEqual([`https://workspace.test/v1/workspace/live/about%2Fteam`]);
  });

  it("answers an internal link with the frame's own URL, while assets stay on the proxy", async () => {
    state.workspace = () =>
      new Response(
        `<!doctype html><html><head><meta name="preview-revision" content="${IDENTITY}"></head><body>
          <a href="/v1/workspace/live/about%2Fteam?x=1&amp;y=2">Our team</a>
          <a href="https://example.org/elsewhere">Elsewhere</a>
          <a href="#main">Top</a>
          <img src="/v1/workspace/live/og.jpg" alt="">
        </body></html>`,
        {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "x-preview-revision": IDENTITY,
            "x-preview-state": "live",
            "x-preview-mount": `/v1/workspace/live`,
          },
        },
      );
    const proposal = await change({ revision: revision as unknown as undefined });
    const answer = await frame(proposal.id);
    const html = await answer.text();
    const reviewId = state.reviewIds[proposal.id];

    const link = html.match(/<a href="([^"]+)">Our team<\/a>/)?.[1]?.replace(/&amp;/g, "&") ?? "";
    expect(link).toContain(`/c/tenant-a/preview/${proposal.id}/frame?`);
    expect(link).toContain("r=");
    expect(link).toContain("path=%2Fabout%252Fteam%3Fx%253D1%2526y%253D2");
    expect(link).not.toContain("/asset/");
    expect(html).toContain('<a href="https://example.org/elsewhere">Elsewhere</a>');
    expect(html).toContain('<a href="#main">Top</a>');
    expect(html).toContain(`src="https://app.test/c/tenant-a/preview/${proposal.id}/asset/og.jpg?r=${reviewId}"`);
  });

  it("asks the live site for the encoded route too", async () => {
    const proposal = await change({ preview: { css: ".brand__name { letter-spacing: 2px !important; }" } });

    await frame(proposal.id, "&path=/about%2Fteam");

    expect(state.calls.filter((url) => url.startsWith("https://www.example.com")).map((url) => new URL(url).pathname)).toEqual([
      "/about%2Fteam",
    ]);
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
  it("restores a prepared revision's stored content before drawing it, and only when the workspace has none", async () => {
    state.reviewContent = "missing";
    const proposal = await change({ revision: revision as unknown as undefined });
    const digest = state.contentDigest!;
    const answer = await frame(proposal.id, `&c=${digest}`);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-source")).toBe("live");
    expect(state.writes).toEqual([
      {
        method: "POST",
        url: `https://workspace.test/v1/workspace/revision/${IDENTITY}/review-content`,
        body: expect.any(String),
      },
    ]);
    const posted = JSON.parse(state.writes[0]!.body!) as { digest: string; content_text: string };
    expect(posted.digest).toBe(digest);
    expect(JSON.parse(posted.content_text)).toEqual({ settings: { title: "Fixture Site" }, menus: {}, entries: {} });
    expect(answer.headers.get("x-preview-content")).toBe(digest);

    // Drawn again with the content now present: the question is asked, and nothing is written.
    await frame(proposal.id, `&c=${digest}`);
    expect(state.writes).toHaveLength(1);
  });

  it("never asks about content for a change that has no revision", async () => {
    const proposal = await change({ preview: { css: ".brand__name { letter-spacing: 2px !important; }" } });

    const answer = await frame(proposal.id);

    expect(answer.headers.get("x-preview-source")).toBe("approximation");
    expect(state.calls.filter((url) => url.includes("/review-content"))).toEqual([]);
  });

  it("fails closed without falling back to the sketch when the reviewed content cannot be restored", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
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
    expect(html).toContain("could not be prepared");
    expect(html).not.toContain("This is an approximation");
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);
    const line = logged.mock.calls.map((call) => call.map(String).join(" ")).find((text) => text.includes("before drawing it"));
    expect(line).toContain(`could not restore revision ${IDENTITY}'s content before drawing it`);
    logged.mockRestore();
  });

  it("fails closed when the workspace accepts a restore but does not confirm the reviewed digest", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    state.reviewContent = "unconfirmed";
    const proposal = await change({ revision: revision as unknown as undefined });

    const answer = await frame(proposal.id);

    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("did not confirm");
    expect(state.writes).toHaveLength(1);
    logged.mockRestore();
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
  it("draws through the stored review's revision and restores its exact bytes; without one it keeps the sketch path", async () => {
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
    expect(shown?.revision).toEqual({
      identity: IDENTITY,
      state: "prepared",
      baseCommit: "abc123",
      manifest: [],
      manifestTotal: 0,
      error: null,
      preparedAt: review.frozen_at,
    });

    state.reviewContent = "missing";
    const answer = await frame(held.id);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-source")).toBe("live");
    expect(answer.headers.get("x-preview-content")).toBe(review.content_digest);
    expect(await answer.text()).toContain("the revision");
    expect(state.writes).toHaveLength(1);
    const posted = JSON.parse(state.writes[0]!.body!) as { digest: string; content_text: string };
    expect(posted).toEqual({ digest: review.content_digest, content_text: review.content_text });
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

    // The newer review is served exactly as before.
    const newer = await frame(second.id);
    expect(newer.status).toBe(200);
    expect(newer.headers.get("x-preview-source")).toBe("live");
  });

  it("still serves a change whose stored review is ready", async () => {
    const proposal = await change({ revision: revision as unknown as undefined });

    const answer = await frame(proposal.id);

    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-source")).toBe("live");
    expect(await answer.text()).toContain("the revision");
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

describe("the query the asset proxy forwards to the workspace", () => {
  async function getAsset(proposalId: string, query: string) {
    const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route");
    return GET(
      new Request(`https://app.test/c/tenant-a/preview/${proposalId}/asset/@fs/tmp/src/Shell.astro?${query}`),
      {
        params: Promise.resolve({
          customerId: "tenant-a",
          proposalId,
          path: ["@fs", "tmp", "src", "Shell.astro"],
        }),
      },
    );
  }

  function preparedModule() {
    state.workspace = () =>
      new Response("export const shell = 1;", {
        status: 200,
        headers: {
          "content-type": "text/javascript",
          "x-preview-revision": IDENTITY,
          "x-preview-mount": `/v1/workspace/live`,
        },
      });
  }

  it("restores bare flags Next serialized with a trailing = and drops the exact review id", async () => {
    preparedModule();
    const proposal = await change({ revision: revision as unknown as undefined });
    const reviewId = state.reviewIds[proposal.id]!;

    const answer = await getAsset(proposal.id, `astro=&type=script&index=0&lang.ts=&r=${reviewId}`);

    expect(answer.status).toBe(200);
    const forwarded = state.calls.find((url) => url.includes("/v1/workspace/live/"));
    expect(forwarded).toBe(
      `https://workspace.test/v1/workspace/live/@fs/tmp/src/Shell.astro?astro&type=script&index=0&lang.ts`,
    );
    expect(forwarded).not.toContain("lang.ts=");
    expect(forwarded).not.toContain(`r=${reviewId}`);
  });

  it("keeps a query value that legitimately ends with = while dropping the review id", async () => {
    preparedModule();
    const proposal = await change({ revision: revision as unknown as undefined });
    const reviewId = state.reviewIds[proposal.id]!;

    const answer = await getAsset(proposal.id, `token=abc=&r=${reviewId}`);

    expect(answer.status).toBe(200);
    expect(state.calls.find((url) => url.includes("/v1/workspace/live/"))).toBe(
      `https://workspace.test/v1/workspace/live/@fs/tmp/src/Shell.astro?token=abc=`,
    );
  });

  it("drops a percent-encoded spelling of the review parameter", async () => {
    preparedModule();
    const proposal = await change({ revision: revision as unknown as undefined });
    const reviewId = state.reviewIds[proposal.id]!;

    const answer = await getAsset(proposal.id, `x=1&%72=${reviewId}`);

    expect(answer.status).toBe(200);
    expect(state.calls.find((url) => url.includes("/v1/workspace/live/"))).toBe(
      `https://workspace.test/v1/workspace/live/@fs/tmp/src/Shell.astro?x=1`,
    );
  });
});

describe("the CSS the asset proxy returns for a prepared revision", () => {
  it("moves mounted and raw urls onto the proxy once, without nesting the mount", async () => {
    const mount = `/v1/workspace/live`;
    const css = [
      `@font-face{src:url(${mount}/fonts/allura.woff2) format("woff2")}`,
      `.raw{background:url(/img/icon.png)}`,
      `.query{background:url(${mount}/img/photo.webp?v=2)}`,
    ].join("");
    state.workspace = () =>
      new Response(css, {
        status: 200,
        headers: {
          "content-type": "text/css",
          "x-preview-revision": IDENTITY,
          "x-preview-state": "live",
          "x-preview-mount": mount,
        },
      });
    const proposal = await change({ revision: revision as unknown as undefined });
    const reviewId = state.reviewIds[proposal.id]!;
    const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route");

    const answer = await GET(
      new Request(`https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/Header.astro?type=style&lang.css&r=${reviewId}`),
      { params: Promise.resolve({ customerId: "tenant-a", proposalId: proposal.id, path: ["src", "Header.astro"] }) },
    );
    const out = await answer.text();
    const prefix = `https://app.test/c/tenant-a/preview/${proposal.id}/asset`;

    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toContain("text/css");
    expect(out).toContain(`url(${prefix}/fonts/allura.woff2?r=${reviewId})`);
    expect(out).toContain(`url(${prefix}/img/icon.png?r=${reviewId})`);
    expect(out).toContain(`url(${prefix}/img/photo.webp?v=2&r=${reviewId})`);
    expect(out).not.toContain(`${prefix}${mount}`);
    expect(out).not.toContain(`${mount}/fonts`);
    expect(out.match(new RegExp(`r=${reviewId}`, "g"))).toHaveLength(3);
    expect(state.calls.find((url) => url.includes("/v1/workspace/live/"))).toBe(
      `https://workspace.test/v1/workspace/live/src/Header.astro?type=style&lang.css`,
    );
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

  it("never stands in for a reviewed revision whose workspace is not configured", async () => {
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
    expect(html).toContain("could not be prepared");
    expect(html).not.toContain("letter-spacing: 2px !important");
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);
  });

  it("draws the running working copy and reports its identity after an edit moved it past the proposal", async () => {
    const moved = "rev-9999888877776666";
    state.workspace = () =>
      new Response(`<!doctype html><html><head><meta name="preview-revision" content="${moved}"></head><body>the newer working copy</body></html>`, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-preview-revision": moved,
          "x-preview-state": "live",
          "x-preview-mount": "/v1/workspace/live",
        },
      });
    const proposal = await change({ revision: revision as unknown as undefined });
    const answer = await frame(proposal.id);
    const html = await answer.text();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-revision")).toBe(moved);
    expect(answer.headers.get("x-preview-source")).toBe("live");
    expect(html).toContain("the newer working copy");
  });
});

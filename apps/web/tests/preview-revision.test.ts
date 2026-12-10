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
<link rel="stylesheet" href="/v1/workspace/preview/${IDENTITY}/src/Header.astro?astro&type=style&lang.css">
</head><body><header><img class="brand__mark" src="/v1/workspace/preview/${IDENTITY}/brand/lotus-128.webp" srcset="/v1/workspace/preview/${IDENTITY}/brand/lotus-128.webp 2x, /v1/workspace/preview/${IDENTITY}/brand/lotus-192.webp 3x" alt=""><span class="brand__name">Susi MacDonald</span></header><p>the revision</p>
<script type="module" src="/v1/workspace/preview/${IDENTITY}/src/scripts/city-walk.js"></script></body></html>`;

beforeEach(async () => {
  process.env.SESSION_SECRET = "test-secret";
  state.calls = [];
  state.workspace = null;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    state.calls.push(url);
    if (url.startsWith("https://workspace.test/")) {
      const answer = state.workspace
        ? await state.workspace()
        : new Response(REVISION_DOCUMENT, {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "x-preview-revision": IDENTITY,
              "x-preview-state": "prepared",
              "x-preview-mount": `/v1/workspace/preview/${IDENTITY}`,
            },
          });
      return answer;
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
  return createProposal(state.database, {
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
}

async function frame(proposalId: string, query = ""): Promise<Response> {
  const { frameToken } = await import("@/lib/preview-frame-token");
  const token = await frameToken("tenant-a", proposalId);
  const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/frame/route");
  return GET(new Request(`https://app.test/c/tenant-a/preview/${proposalId}/frame?k=${token}${query}`), {
    params: Promise.resolve({ customerId: "tenant-a", proposalId }),
  });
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
    expect(answer.headers.get("x-preview-source")).toBe("revision");
    // The document is the revision's own: the workspace wrote the identity into it.
    expect(html).toContain(`content="${IDENTITY}"`);
    expect(html).toContain("the revision");
    expect(html).not.toContain("the live page");
    // The revision's files come through this change's asset proxy, on our own origin.
    expect(html).toContain(`src="https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/scripts/city-walk.js"`);
    expect(html).toContain(`href="https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/Header.astro?astro&type=style&lang.css"`);
    /* Both candidates, not just src: a browser given a srcset never asks for src, so a candidate
       left on the site's mount would be fetched from the dashboard's own root and 404. */
    expect(html).toContain(
      `srcset="https://app.test/c/tenant-a/preview/${proposal.id}/asset/brand/lotus-128.webp 2x, https://app.test/c/tenant-a/preview/${proposal.id}/asset/brand/lotus-192.webp 3x"`,
    );
    // The live site was never asked for anything.
    expect(state.calls.filter((url) => url.startsWith("https://www.example.com"))).toEqual([]);
    // The workspace was asked for this revision, with the tenant's own credential.
    expect(state.calls[0]).toBe(`https://workspace.test/v1/workspace/preview/${IDENTITY}/`);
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
            "x-preview-mount": `/v1/workspace/preview/${IDENTITY}`,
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

  it("says a failed preparation in the workspace's own words when a note comes with it", async () => {
    state.workspace = () =>
      new Response(`<!doctype html><html><head><meta name="preview-revision" content="${IDENTITY}"></head><body>the last good revision</body></html>`, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-preview-revision": IDENTITY,
          "x-preview-state": "prepared",
          "x-preview-mount": `/v1/workspace/preview/${IDENTITY}`,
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
    await frame(proposal.id, "&path=%2Fhomes");
    await frame(proposal.id, "&path=%2Fhomes");
    expect(state.calls).toEqual([
      `https://workspace.test/v1/workspace/preview/${IDENTITY}/homes`,
      `https://workspace.test/v1/workspace/preview/${IDENTITY}/homes`,
    ]);
  });
});

describe("the labelled approximation", () => {
  it("is drawn only when the workspace cannot answer, and says it is not verified", async () => {
    state.workspace = () => {
      throw new Error("connection refused");
    };
    const proposal = await change({
      revision: revision as unknown as undefined,
      preview: { html: [{ find: "<span class=\"brand__name\">Susi MacDonald</span>", replace: "<span class=\"brand__name\">Susi M.</span>" }] },
    });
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

  it("never stands in for a revision whose workspace simply is not configured", async () => {
    await state.database.prepare("DELETE FROM site_agents").run();
    const proposal = await change({
      revision: revision as unknown as undefined,
      preview: { css: ".brand__name { letter-spacing: 2px !important; }" },
    });
    const answer = await frame(proposal.id);
    expect(answer.headers.get("x-preview-source")).toBe("approximation");
    expect(await answer.text()).toContain("letter-spacing: 2px !important");
  });
});

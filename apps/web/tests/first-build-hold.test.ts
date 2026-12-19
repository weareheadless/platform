import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { D1Database } from "@/lib/d1";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * SITE-STANDARD first build: the first build is one workspace turn writing the site's pages,
 * theme and menus as code in the site repository (`src/site/`), recorded as one held code
 * proposal/review for the owner's press. It writes nothing to CMS pages, theme or code, creates
 * no CMS pending change, and nothing is published or live before the owner approves.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as D1Database,
  sqlite: null as unknown as ReturnType<typeof testDatabase>["sqlite"],
  ensured: [] as { id: string; code_repo: string | null }[],
  askCalls: [] as { message: string; context?: string; conversationId: number | null }[],
  mcpCalls: [] as string[],
  siteApiCalls: [] as string[],
  reviews: [] as { siteId: string; proposalId: string | null | undefined; identity: string | null | undefined }[],
  replies: {
    text: "Your new site has a home page and contact page. It is ready for you to look at and approve.",
    dirty: true,
    files: ["src/site/config.ts", "src/site/pages/home.ts", "src/site/pages/contact.ts"],
    diff: "- export const HOME_PAGE = ...\n+ export const HOME_PAGE = { title: \"Linden Bakery\" ... }",
  },
}));

const AGENT_ROW_TOKEN = "workspace-fixture-token";

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: {}, ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) } }),
}));

vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "fixture", y: "fixture", d: "fixture" }),
}));

vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  readDesigns: async () => ({
    studio: { name: "Studio", recipe: "Studio recipe fixture", directions: {}, pages: ["home", "engine"] },
  }),
  siteApi: async (_siteId: string, _jwk: unknown, path: string, init: RequestInit = {}) => {
    state.siteApiCalls.push(`${init.method ?? "GET"} ${path}`);
    if (path === "/_emdash/api/settings" && (init.method ?? "GET") === "POST") return {};
    throw new Error(`unexpected siteApi ${init.method ?? "GET"} ${path}`);
  },
}));

vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  readDesigns: async () => ({
    studio: { name: "Studio", recipe: "Studio recipe fixture", directions: {}, pages: ["home", "engine"] },
  }),
  siteMcpToken: async () => "fixture-token",
}));

vi.mock("@/lib/site-repo", () => ({
  ensurePlatformWorkspace: async (_database: unknown, site: { id: string; name: string | null; code_repo: string | null }) => {
    state.ensured.push({ id: site.id, code_repo: site.code_repo });
    state.sqlite!
      .prepare(
        "INSERT OR IGNORE INTO site_agents (site_id, workspace_id, base_url, token, conversation_id, created_at, updated_at) VALUES (?, ?, 'https://workspace.test/v1/workspace', ?, NULL, '2026-12-18T00:00:00Z', '2026-12-18T00:00:00Z')",
      )
      .run(site.id, site.id, AGENT_ROW_TOKEN);
    state.sqlite!.prepare("UPDATE sites SET code_repo = ? WHERE id = ?").run(`${site.id}-site`, site.id);
    return {
      siteId: site.id,
      repository: `${site.id}-site`,
      repoCreated: true,
      repoPopulated: true,
      templateBasis: "default",
      templateCommit: "fixture",
      workspaceId: site.id,
      workspaceCreated: true,
    };
  },
}));

vi.mock("@/lib/site-agent-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-agent-api")>()),
  saveSiteAgent: async (_database: unknown, agent: { siteId: string; conversationId?: number | null }) => {
    state.sqlite!
      .prepare("UPDATE site_agents SET conversation_id = ? WHERE site_id = ?")
      .run(agent.conversationId ?? null, agent.siteId);
  },
  askSiteAgent: async (agent: { conversationId: number | null }, message: string, _onStep?: unknown, options: { context?: string } = {}) => {
    state.askCalls.push({ message, context: options.context, conversationId: agent.conversationId });
    return {
      reply: state.replies.text,
      steps: [],
      conversationId: 42,
      jobId: 7,
      timings: null,
      working: state.replies.dirty
        ? {
            dirty: true,
            files: state.replies.files,
            diff: state.replies.diff,
            patch: null,
            revision: {
              identity: "rev-aaaabbbbccccdddd",
              state: "prepared",
              base_commit: "1111111111111111111111111111111111111111",
              tree: "2222222222222222222222222222222222222222",
            },
          }
        : { dirty: false, files: [], diff: "", patch: null },
    };
  },
}));

vi.mock("@/lib/site-reviews", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-reviews")>()),
  freezeReview: async (_database: unknown, site: { id: string }, input: { proposalId?: string | null; identity?: string | null }) => {
    state.reviews.push({ siteId: site.id, proposalId: input.proposalId, identity: input.identity });
    return { id: "review-1", status: "ready" } as never;
  },
  restoreReviewContent: async () => ({ digest: "0".repeat(64) }),
}));

vi.mock("@/lib/site-mcp", () => ({
  mcp: async (_url: string, _token: string, method: string, params: Record<string, unknown>) => {
    state.mcpCalls.push(`mcp:${method}:${String(params?.name ?? "")}`);
    throw new Error("the code first build must not call the site MCP server");
  },
}));

function world(design: string | null = null) {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, brief, design, code_repo) VALUES ('site-a', 'tenant-a', 'Linden Bakery', 'https://fixture.invalid', 'ready', 'emdash', 'platform', 'A neighbourhood bakery on Linden Street.', ?, NULL)",
    )
    .run(design);
  state.database = database;
  state.sqlite = sqlite;
  state.ensured.length = 0;
  state.askCalls.length = 0;
  state.mcpCalls.length = 0;
  state.siteApiCalls.length = 0;
  state.reviews.length = 0;
  state.replies = {
    text: "Your new site has a home page and contact page. It is ready for you to look at and approve.",
    dirty: true,
    files: ["src/site/config.ts", "src/site/pages/home.ts", "src/site/pages/contact.ts"],
    diff: "- export const HOME_PAGE = ...\n+ export const HOME_PAGE = { title: \"Linden Bakery\" ... }",
  };
  return { database, sqlite };
}

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  name: "Linden Bakery",
  url: "https://fixture.invalid",
  status: "ready",
  provider: "emdash",
  hosting: "platform",
  brief: "A neighbourhood bakery on Linden Street.",
  brief_used_at: null,
  design: null,
  direction: null,
  code_repo: null,
} as never;

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  world();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the SITE-STANDARD first build", () => {
  it("writes the site's code in one workspace turn and holds one code review, with no CMS pages/theme/code write and nothing live", async () => {
    const { database, sqlite } = world();

    const { firstBuildTurn } = await import("@/lib/webmaster");
    await firstBuildTurn(database, site, "A neighbourhood bakery on Linden Street.", "owner");

    // The repository/workspace is ensured before the build runs, and one workspace turn is asked.
    expect(state.ensured).toEqual([{ id: "site-a", code_repo: null }]);
    expect(state.askCalls).toHaveLength(1);
    const prompt = `${state.askCalls[0]!.context ?? ""}\n\n${state.askCalls[0]!.message}`;
    expect(prompt).toContain("A neighbourhood bakery on Linden Street.");
    expect(prompt).toContain("src/site/pages/");
    expect(prompt).toContain("src/site/config.ts");
    expect(prompt).toContain("npm run build");
    expect(prompt).toContain("uncommitted");
    expect(prompt).toContain("never write pages, theme or code to the CMS");

    // No MCP/CMS page, theme or code write happened: no pending CMS change, nothing live.
    expect(state.mcpCalls).toEqual([]);
    expect(state.siteApiCalls).toEqual(["POST /_emdash/api/settings"]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_publishes").get()).toMatchObject({ n: 0 });

    // Exactly one held code proposal, branchless (not staged/published), pointing at the prepared
    // workspace revision; its review was frozen once against that exact source.
    const proposals = sqlite.prepare("SELECT id, message, branch, status, preview_json FROM code_proposals").all() as {
      id: string;
      message: string;
      branch: string;
      status: string;
      preview_json: string;
    }[];
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ message: "Build your new site from your description", branch: "", status: "proposed" });
    expect(JSON.parse(proposals[0]!.preview_json).revision).toMatchObject({
      identity: "rev-aaaabbbbccccdddd",
      state: "prepared",
      baseCommit: "1111111111111111111111111111111111111111",
    });
    expect(state.reviews).toEqual([{ siteId: "site-a", proposalId: proposals[0]!.id, identity: "rev-aaaabbbbccccdddd" }]);

    // The chat has the brief and one assistant answer, and the workspace conversation is kept.
    const messages = sqlite.prepare("SELECT role, body FROM chat_messages ORDER BY rowid").all() as { role: string; body: string }[];
    expect(messages).toEqual([
      { role: "user", body: "A neighbourhood bakery on Linden Street." },
      { role: "assistant", body: "Your new site has a home page and contact page. It is ready for you to look at and approve." },
    ]);
    expect(sqlite.prepare("SELECT conversation_id FROM site_agents WHERE site_id = 'site-a'").get()).toMatchObject({ conversation_id: 42 });
  });

  it("writes a chosen design as code in the same first-build turn (theme.design and the design's own page blocks)", async () => {
    const { database } = world("studio");
    const designSite = { ...(site as Record<string, unknown>), design: "studio", direction: null } as never;

    const { firstBuildTurn } = await import("@/lib/webmaster");
    await firstBuildTurn(database, designSite, "A neighbourhood bakery on Linden Street.", "owner");

    expect(state.askCalls).toHaveLength(1);
    const prompt = `${state.askCalls[0]!.context ?? ""}\n\n${state.askCalls[0]!.message}`;
    expect(prompt).toContain("src/designs/studio/recipe.md");
    expect(prompt).toContain("src/designs/studio/site/");
    expect(prompt).toContain("cp src/designs/studio/site/config.ts src/site/config.ts");
    expect(prompt).not.toContain("pack.json");
    expect(prompt).toContain('theme.design is already "studio"');
    expect(state.mcpCalls).toEqual([]);
  });

  it("does not hold or index a build that leaves no changes in the working copy", async () => {
    const { database, sqlite } = world();
    state.replies.dirty = false;

    const { firstBuildTurn } = await import("@/lib/webmaster");
    await firstBuildTurn(database, site, "A neighbourhood bakery on Linden Street.", "owner");

    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM code_proposals").get()).toMatchObject({ n: 0 });
    expect(state.reviews).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    // The answer is still written so the chat is not left waiting.
    const answer = sqlite.prepare("SELECT body FROM chat_messages WHERE role = 'assistant'").get() as { body: string };
    expect(answer.body).toContain("ready for you to look at and approve");
  });
});

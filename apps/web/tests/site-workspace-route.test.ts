import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, releases: null as unknown }));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: { SITE_RELEASES: state.releases } }),
}));
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteFront: async () => "a1b2c3d4e5f6",
}));

import { POST as workspacePost } from "@/app/api/ops/site-workspace/route";
import { readSiteById } from "@/lib/sites";
import { resolveAgentToken } from "@/lib/site-agent-api";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const PLATFORM_REPO = "weareheadless/platform";
const FRONT_TREE = "1".repeat(40);
const PLATFORM_COMMIT = "2".repeat(40);
const OTHER_COMMIT = "3".repeat(40);
const SITE_ID = "weareheadless-com";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

type Entry = { path: string; mode: string; type: string; sha: string };
type Call = { method: string; path: string; body: Record<string, unknown> | null };

function request(body: unknown, token: string | null = OPS): Request {
  return new Request("https://platform.test/api/ops/site-workspace", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
}

function siteRow(options: { hosting?: string; provider?: string } = {}) {
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, code_repo, created_at, updated_at) VALUES (?, 'cust-1', 'We Are Headless', 'https://weareheadless.com', 'ready', ?, ?, NULL, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(SITE_ID, options.provider ?? "emdash", options.hosting ?? "platform");
}

function seedEngineFront(source?: { repo: string; sha: string; tree: string }) {
  const objects = new Map<string, Uint8Array>();
  state.releases = {
    async get(key: string) {
      const value = objects.get(key);
      return value ? { arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer } : null;
    },
  };
  if (source) {
    const manifest = { version: "a1b2c3d4e5f6", createdAt: "2026-12-14T00:00:00.000Z", contract: "content-v1", assets: {}, designs: {}, source };
    objects.set("fronts/a1b2c3d4e5f6/manifest.json", new TextEncoder().encode(JSON.stringify(manifest)));
  }
  return objects;
}

/** A small GitHub API stub: one platform front tree, one target repository, blobs copied verbatim. */
function githubStub(options: {
  targetExists?: boolean;
  targetHasMain?: boolean;
  emptyRepoConflict?: boolean;
  calls: Call[];
  platformFrontTree?: string;
  platformTreeEntries?: Entry[];
  sourceCommitAvailable?: boolean;
}) {
  const blobs = new Map<string, string>();
  const targetBlobs = new Map<string, string>();
  const targetTree: Entry[] = [];
  const platformEntries: Entry[] = options.platformTreeEntries ?? [
    { path: "package.json", mode: "100644", type: "blob", sha: "a".repeat(40) },
    { path: "src/designs/index.ts", mode: "100644", type: "blob", sha: "b".repeat(40) },
  ];
  for (const entry of platformEntries) blobs.set(entry.sha, `content:${entry.path}`);
  let createdCommit = "";
  let exists = options.targetExists === true;
  let hasMain = options.targetHasMain === true;
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const raw = init?.body;
    const body = typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : null;
    const path = url.pathname;
    options.calls.push({ method, path: `${path}${url.search}`, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

    if (method === "GET" && path === `/repos/${PLATFORM_REPO}/git/commits/${PLATFORM_COMMIT}`) {
      return json({ sha: PLATFORM_COMMIT, tree: { sha: "9".repeat(40) } });
    }
    if (method === "GET" && path === `/repos/${PLATFORM_REPO}/git/commits/${OTHER_COMMIT}`) {
      if (options.sourceCommitAvailable === false) return json({ message: "Not Found" }, 404);
      return json({ sha: OTHER_COMMIT, tree: { sha: "8".repeat(40) } });
    }
    if (method === "GET" && path === `/repos/${PLATFORM_REPO}/git/ref/heads/main`) {
      return json({ object: { sha: PLATFORM_COMMIT } });
    }
    if (method === "GET" && (path === `/repos/${PLATFORM_REPO}/git/trees/${"9".repeat(40)}` || path === `/repos/${PLATFORM_REPO}/git/trees/${"8".repeat(40)}`)) {
      return json({ tree: [{ path: "front", type: "tree", sha: options.platformFrontTree ?? FRONT_TREE }] });
    }
    if (method === "GET" && path === `/repos/${PLATFORM_REPO}/git/trees/${FRONT_TREE}`) {
      return json({ truncated: false, tree: platformEntries });
    }
    if (method === "GET" && path.startsWith(`/repos/${PLATFORM_REPO}/git/blobs/`)) {
      const sha = path.split("/").pop()!;
      return new Response(blobs.get(sha) ?? "", { status: blobs.has(sha) ? 200 : 404 });
    }

    const target = `weareheadless/${SITE_ID}-site`;
    if (method === "GET" && path === `/repos/${target}`) {
      return exists ? json({ full_name: target, private: true, default_branch: "main" }) : json({ message: "Not Found" }, 404);
    }
    if (method === "POST" && path === "/orgs/weareheadless/repos") {
      exists = true;
      return json({ full_name: target, private: true }, 201);
    }
    if (method === "GET" && path === `/repos/${target}/git/ref/heads/main`) {
      if (hasMain) return json({ object: { sha: "c".repeat(40) } });
      return options.emptyRepoConflict
        ? json({ message: "Git Repository is empty." }, 409)
        : json({ message: "Not Found" }, 404);
    }
    if (method === "PUT" && path === `/repos/${target}/contents/.wh-initialize`) {
      hasMain = true;
      return json({ content: { path: ".wh-initialize" }, commit: { sha: "f".repeat(40) } }, 201);
    }
    if (method === "POST" && path === "/graphql") {
      createdCommit = "e".repeat(40);
      return json({ data: { createCommitOnBranch: { commit: { oid: createdCommit } } } });
    }
    if (method === "POST" && path === `/repos/${target}/git/blobs`) {
      const content = Buffer.from(String(body?.content ?? ""), "base64").toString("utf8");
      const sha = createHash("sha1").update(content).digest("hex");
      targetBlobs.set(sha, content);
      return json({ sha }, 201);
    }
    if (method === "POST" && path === `/repos/${target}/git/trees`) {
      const tree = body?.tree as Entry[];
      targetTree.splice(0, targetTree.length, ...tree);
      return json({ sha: "d".repeat(40) }, 201);
    }
    if (method === "POST" && path === `/repos/${target}/git/commits`) {
      createdCommit = "e".repeat(40);
      return json({ sha: createdCommit }, 201);
    }
    if (method === "POST" && path === `/repos/${target}/git/refs`) {
      hasMain = true;
      return json({ ref: "refs/heads/main", object: { sha: createdCommit } }, 201);
    }
    if (method === "PATCH" && path === `/repos/${target}`) {
      return json({ full_name: target, default_branch: "main" });
    }
    return json({ message: `unexpected ${method} ${path}` }, 500);
  });
}

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  state.database = database;
  state.releases = null;
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  env.set("GITHUB_CODE_TOKEN", "github-code-fixture");
  env.set("GITHUB_PLATFORM_REPO", PLATFORM_REPO);
  env.set("CLOUDFLARE_ACCOUNT_ID", "a56e5e6ad51b52baa84d4c88a26c2161");
  env.set("CLOUDFLARE_SITES_TOKEN", "cf-sites-fixture");
  seedCustomer(sqlite, "cust-1");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/ops/site-workspace", () => {
  it("creates the private site repository from the default front and seals one workspace row", async () => {
    siteRow();
    seedEngineFront();
    const calls: Call[] = [];
    vi.stubGlobal("fetch", githubStub({ calls }));

    const response = await workspacePost(request({ siteId: SITE_ID }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      dryRun: false,
      siteId: SITE_ID,
      repository: `weareheadless/${SITE_ID}-site`,
      repoCreated: true,
      repoPopulated: true,
      templateBasis: "default",
      templateCommit: PLATFORM_COMMIT,
      workspaceId: SITE_ID,
      workspaceCreated: true,
    });
    expect(JSON.stringify(body)).not.toContain("github-code-fixture");

    // Private repo creation, initial Contents commit, two blobs, one root commit on main.
    const create = calls.find((call) => call.method === "POST" && call.path === "/orgs/weareheadless/repos");
    expect(create?.body).toMatchObject({ name: `${SITE_ID}-site`, private: true, auto_init: false });
    const init = calls.find((call) => call.method === "PUT" && call.path === `/repos/weareheadless/${SITE_ID}-site/contents/.wh-initialize`);
    expect(init?.body).toMatchObject({ branch: "main" });
    const commit = calls.find((call) => call.method === "POST" && call.path === "/graphql");
    const input = (commit?.body?.variables as { input?: Record<string, unknown> } | undefined)?.input as
      | { branch?: unknown; expectedHeadOid?: string; fileChanges?: { additions?: Array<{ path: string }>; deletions?: unknown } }
      | undefined;
    expect(input?.branch).toEqual({ repositoryNameWithOwner: `weareheadless/${SITE_ID}-site`, branchName: "main" });
    expect(input?.expectedHeadOid).toBe("f".repeat(40));
    expect(input?.fileChanges?.additions?.map((entry) => entry.path)).toEqual([
      "package.json",
      "src/designs/index.ts",
    ]);
    expect(input?.fileChanges?.deletions).toEqual([{ path: ".wh-initialize" }]);
    expect(calls.some((call) => call.method === "POST" && call.path.endsWith("/git/blobs"))).toBe(false);
    expect(calls.some((call) => call.path.includes("packages/sites"))).toBe(false);

    const site = await readSiteById(database, SITE_ID);
    expect(site?.code_repo).toBe(`weareheadless/${SITE_ID}-site`);
    const agent = sqlite
      .prepare("SELECT workspace_id, base_url, token, token_sealed FROM site_agents WHERE site_id = ?")
      .get(SITE_ID) as { workspace_id: string; base_url: string; token: string | null; token_sealed: string };
    expect(agent.workspace_id).toBe(SITE_ID);
    expect(agent.base_url).toBe("https://workspace.weareheadless.com/v1/workspace");
    expect(agent.token).toBeNull();
    expect(agent.token_sealed).not.toContain("workspace.weareheadless.com");
    expect(await resolveAgentToken(agent.token_sealed, agent.token)).toMatch(/^[0-9a-f]{64}$/);

    // Idempotent: a second call creates no repository, commits nothing and keeps the same bearer.
    const before = calls.length;
    const again = await workspacePost(request({ siteId: SITE_ID }));
    const second = (await again.json()) as Record<string, unknown>;
    expect(second).toMatchObject({ repoCreated: false, repoPopulated: false, workspaceCreated: false });
    expect(calls.slice(before).some((call) => call.method !== "GET")).toBe(false);
    const after = sqlite.prepare("SELECT token_sealed FROM site_agents WHERE site_id = ?").get(SITE_ID) as { token_sealed: string };
    expect(after.token_sealed).toBe(agent.token_sealed);
  });

  it("copies the front the installed front was built from when its platform commit is still present", async () => {
    siteRow();
    seedEngineFront({ repo: PLATFORM_REPO, sha: OTHER_COMMIT, tree: "8".repeat(40) });
    const calls: Call[] = [];
    vi.stubGlobal("fetch", githubStub({ calls, sourceCommitAvailable: true }));

    const body = (await (await workspacePost(request({ siteId: SITE_ID }))).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ templateBasis: "installed-front", templateCommit: OTHER_COMMIT });
  });

  it("falls back to the default front when the installed front's source commit is gone", async () => {
    siteRow();
    seedEngineFront({ repo: PLATFORM_REPO, sha: OTHER_COMMIT, tree: "8".repeat(40) });
    const calls: Call[] = [];
    vi.stubGlobal("fetch", githubStub({ calls, sourceCommitAvailable: false }));

    const body = (await (await workspacePost(request({ siteId: SITE_ID }))).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ templateBasis: "default", templateCommit: PLATFORM_COMMIT });
  });

  it("populates an existing empty repository without creating a second one", async () => {
    siteRow();
    seedEngineFront();
    const calls: Call[] = [];
    vi.stubGlobal("fetch", githubStub({ calls, targetExists: true, targetHasMain: false, emptyRepoConflict: true }));

    const body = (await (await workspacePost(request({ siteId: SITE_ID }))).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ repoCreated: false, repoPopulated: true });
    expect(calls.some((call) => call.method === "POST" && call.path === "/orgs/weareheadless/repos")).toBe(false);
  });

  it("leaves an existing non-empty repository untouched", async () => {
    siteRow();
    seedEngineFront();
    const calls: Call[] = [];
    vi.stubGlobal("fetch", githubStub({ calls, targetExists: true, targetHasMain: true }));

    const body = (await (await workspacePost(request({ siteId: SITE_ID }))).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ repoCreated: false, repoPopulated: false });
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("dry-runs without calling GitHub or writing anything and refuses non-platform sites", async () => {
    siteRow();
    const fetchStub = vi.fn();
    vi.stubGlobal("fetch", fetchStub);
    const response = await workspacePost(request({ siteId: SITE_ID, dryRun: true }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      dryRun: true,
      siteId: SITE_ID,
      hosting: "platform",
      repository: `weareheadless/${SITE_ID}-site`,
      repositoryConfigured: false,
      workspaceConfigured: false,
    });
    expect(fetchStub).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT code_repo FROM sites WHERE id = ?").get(SITE_ID)).toEqual({ code_repo: null });

    expect((await workspacePost(request({ siteId: SITE_ID }, null))).status).toBe(403);
    expect((await workspacePost(request({ siteId: "nope" }))).status).toBe(404);
    sqlite.prepare("UPDATE sites SET provider = 'wix', hosting = 'wix' WHERE id = ?").run(SITE_ID);
    expect((await workspacePost(request({ siteId: SITE_ID }))).status).toBe(409);
    sqlite.prepare("UPDATE sites SET provider = 'worker', hosting = 'worker' WHERE id = ?").run(SITE_ID);
    expect((await workspacePost(request({ siteId: SITE_ID }))).status).toBe(409);
    sqlite.prepare("UPDATE sites SET provider = 'worker', hosting = 'platform' WHERE id = ?").run(SITE_ID);
    expect((await workspacePost(request({ siteId: SITE_ID }))).status).toBe(409);
  });
});

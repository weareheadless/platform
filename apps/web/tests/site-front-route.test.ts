import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
type Bucket = {
  objects: Map<string, Uint8Array>;
  puts: string[];
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(key: string, value: string | ArrayBuffer | ArrayBufferView, options?: unknown): Promise<unknown>;
};
const state = vi.hoisted(() => ({
  database: null as unknown,
  auth: null as null | { ok: boolean; status?: number; message?: string; claims?: { sub: string } },
  releases: null as unknown as Bucket,
}));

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
vi.mock("@/lib/tenant-gateway-auth", () => ({
  verifyGatewayRequest: async (_request: Request, scope?: string) => {
    if (state.auth?.ok && scope === "write" && state.auth.claims) return state.auth;
    return state.auth!;
  },
}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: { SITE_RELEASES: state.releases } }),
}));

import { POST as frontPost } from "@/app/api/internal/site-front/route";
import { issuePublishGrant, readPublishGrant } from "@/lib/publish-grants";
import { packageFront, type FrontManifest } from "@platform/sites";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const COMMIT = "3f786850e387550fdab836ed7e6dc881de23001b";
const TREE = "9b2b1a3f4c5d6e7f8091a2b3c4d5e6f708192a3b";
const REPO = "weareheadless/site-1-site";
const ENGINE = "ffedbf761b99";
const ACCOUNT = "a56e5e6ad51b52baa84d4c88a26c2161";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

function bucket() {
  const objects = new Map<string, Uint8Array>();
  const puts: string[] = [];
  return {
    objects,
    puts,
    async get(key: string) {
      const value = objects.get(key);
      return value ? { arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer } : null;
    },
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView, _options?: unknown) {
      puts.push(key);
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value as ArrayBuffer);
      objects.set(key, bytes);
      return {};
    },
  };
}

function seedSite(options: { hosting?: string; repo?: string; provider?: string } = {}): void {
  seedCustomer(sqlite, "cust-1");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, code_repo, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture', 'https://site-1.weareheadless.site', 'ready', ?, ?, NULL, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(options.provider ?? "emdash", options.hosting ?? "platform", options.repo ?? REPO);
}

async function artifact(dryRun = false) {
  const root = await mkdtemp(join(tmpdir(), "site-front-"));
  const dist = join(root, "dist");
  await mkdir(join(dist, "server"), { recursive: true });
  await mkdir(join(dist, "client", "_front"), { recursive: true });
  await writeFile(join(dist, "server", "entry.mjs"), "export default { fetch() { return new Response('ok'); } };\n");
  await writeFile(join(dist, "client", "_front", "app.css"), ".a{color:red}\n");
  await writeFile(join(dist, "content-contract.txt"), "content-v1\n");
  await writeFile(join(dist, "site-standard.txt"), "1\n");
  const packaged = await packageFront({ dist, source: { repo: REPO, sha: COMMIT, tree: TREE } });
  const assets: Record<string, string> = {};
  for (const [path, entry] of Object.entries(packaged.assets)) {
    assets[path] = Buffer.from(await readFile(entry.file!)).toString("base64");
  }
  const grant = await issuePublishGrant(database, {
    tenant: "cust-1",
    siteId: "site-1",
    commit: COMMIT,
    dryRun,
  });
  return {
    grantId: grant.id,
    repository: REPO,
    commit: COMMIT,
    tree: TREE,
    manifest: packaged.manifest as FrontManifest,
    modules: Buffer.from(gzipSync(Buffer.from(JSON.stringify(packaged.modules), "utf8"))).toString("base64"),
    assets,
  };
}

function seedEngine(store: Bucket): void {
  const enc = (text: string) => new TextEncoder().encode(text);
  store.objects.set(
    `releases/${ENGINE}/manifest.json`,
    enc(
      JSON.stringify({
        version: ENGINE,
        createdAt: "2026-12-14T00:00:00.000Z",
        mainModule: "index.mjs",
        compatibilityDate: "2026-01-01",
        compatibilityFlags: [],
        crons: [],
        exports: {},
        headers: null,
        assets: {},
        hasEmptyDb: false,
        contracts: ["content-v1"],
      }),
    ),
  );
  store.objects.set(
    `releases/${ENGINE}/modules.json.gz`,
    new Uint8Array(gzipSync(Buffer.from(JSON.stringify({ "index.mjs": "export default { fetch() {} };\n" }), "utf8"))),
  );
}

function cloudflareFetch(calls: Array<{ method: string; path: string; body: string | null }>, options: { tree?: string } = {}) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const rawBody = init?.body;
    const body = typeof rawBody === "string" ? rawBody : rawBody == null ? null : rawBody instanceof FormData ? "[form]" : "[binary]";
    const cfPath = url.pathname.replace(/^\/client\/v4/, "");
    calls.push({ method, path: url.hostname === "api.cloudflare.com" ? cfPath : url.pathname, body: body || null });
    if (url.hostname === "api.github.com") {
      if (url.pathname === `/repos/${REPO}/git/commits/${COMMIT}`) {
        return new Response(JSON.stringify({ sha: COMMIT, tree: { sha: options.tree ?? TREE } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }
    const settingsPath = `/accounts/${ACCOUNT}/workers/dispatch/namespaces/wh-sites/scripts/wh-site-site-1/settings`;
    if (method === "GET" && cfPath === settingsPath) {
      return Response.json({
        success: true,
        result: {
          bindings: [
            { name: "ENGINE_VERSION", type: "plain_text", text: ENGINE },
            { name: "FRONT_VERSION", type: "plain_text", text: "000000000000" },
          ],
        },
      });
    }
    if (method === "GET" && cfPath === `/accounts/${ACCOUNT}/d1/database`) {
      return Response.json({ success: true, result: [{ uuid: "db-1", name: "wh-site-site-1" }] });
    }
    if (method === "POST" && cfPath === `${settingsPath.slice(0, -"/settings".length)}/assets-upload-session`) {
      return Response.json({ success: true, result: { jwt: "jwt", buckets: [] } });
    }
    if (method === "PUT" && cfPath === settingsPath.slice(0, -"/settings".length)) {
      return Response.json({ success: true, result: { id: "wh-site-site-1" } });
    }
    if (
      url.hostname === "api.cloudflare.com" &&
      cfPath.startsWith(`/accounts/${ACCOUNT}/r2/buckets/wh-site-site-1-media/objects/`)
    ) {
      return Response.json({ success: true, result: {} });
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  });
}

function post(body: unknown): Promise<Response> {
  return frontPost(
    new Request("https://platform.test/api/internal/site-front", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  state.database = database;
  state.auth = { ok: true, claims: { sub: "cust-1" } };
  state.releases = bucket();
  env.clear();
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  env.set("GITHUB_CODE_TOKEN", "github-code-fixture");
  env.set("CLOUDFLARE_SITES_TOKEN", "cf-sites-fixture");
  env.set("CLOUDFLARE_ACCOUNT_ID", ACCOUNT);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/internal/site-front", () => {
  it("validates and stores a dry-run front for one site without uploading its Worker", async () => {
    seedSite();
    seedEngine(state.releases);
    const upload = await artifact(true);
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    vi.stubGlobal("fetch", cloudflareFetch(calls));

    const response = await post(upload);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      grantId: upload.grantId,
      siteId: "site-1",
      version: upload.manifest.version,
      stored: true,
      installed: false,
      dryRun: true,
      url: null,
    });
    expect(state.releases.objects.has(`fronts/${upload.manifest.version}/manifest.json`)).toBe(true);
    expect(state.releases.objects.has(`fronts/${upload.manifest.version}/modules.json.gz`)).toBe(true);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    expect(calls.some((call) => call.method === "POST" && call.path.includes("assets-upload-session"))).toBe(false);
    expect((await readPublishGrant(database, upload.grantId))?.status).toBe("issued");
  });

  it("installs the live front on that site only and reports its public URL", async () => {
    seedSite();
    seedEngine(state.releases);
    const upload = await artifact(false);
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    vi.stubGlobal("fetch", cloudflareFetch(calls));

    const response = await post(upload);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      version: upload.manifest.version,
      stored: true,
      installed: true,
      dryRun: false,
      url: "https://site-1.weareheadless.site",
    });
    const uploadCall = calls.find((call) => call.method === "PUT" && call.path.includes("/scripts/wh-site-site-1"));
    expect(uploadCall).toBeTruthy();
    expect(calls.every((call) => !call.path.includes("wh-site-2"))).toBe(true);
    expect((await readPublishGrant(database, upload.grantId))?.status).toBe("issued");
  });

  it("refuses another tenant, a closed grant, a wrong repository, a commit mismatch and a wrong tree", async () => {
    seedSite();
    seedEngine(state.releases);
    const upload = await artifact(false);
    const calls: Array<{ method: string; path: string; body: string | null }> = [];

    state.auth = { ok: true, claims: { sub: "cust-2" } };
    vi.stubGlobal("fetch", cloudflareFetch(calls));
    const otherTenant = await post(upload);
    expect(otherTenant.status).toBe(404);
    expect((await otherTenant.json()).error).toBe("unknown_grant");

    state.auth = { ok: true, claims: { sub: "cust-1" } };
    const wrongRepo = await post({ ...upload, repository: "weareheadless/other-site" });
    expect(wrongRepo.status).toBe(409);
    expect((await wrongRepo.json()).error).toBe("repository_mismatch");

    const wrongCommit = await post({ ...upload, commit: "4a897961f4986610ebc948fe8f7dd992ef34112c" });
    expect(wrongCommit.status).toBe(400);
    expect((await wrongCommit.json()).error).toBe("commit_mismatch");

    const treeFetch = cloudflareFetch(calls, { tree: "1".repeat(40) });
    vi.stubGlobal("fetch", treeFetch);
    const wrongTree = await post(upload);
    expect(wrongTree.status).toBe(400);
    expect((await wrongTree.json()).error).toBe("tree_mismatch");

    await database.prepare("UPDATE publish_grants SET status = 'failed' WHERE id = ?1").bind(upload.grantId).run();
    vi.stubGlobal("fetch", cloudflareFetch(calls));
    const closed = await post(upload);
    expect(closed.status).toBe(409);
    expect((await closed.json()).error).toBe("grant_closed");
  });

  it("refuses an unauthorized caller and a non-platform site", async () => {
    seedSite({ hosting: "wix", provider: "wix", repo: "weareheadless/site-1-site" });
    seedEngine(state.releases);
    const upload = await artifact(false);
    state.auth = { ok: false, status: 401, message: "Unauthorized" };
    vi.stubGlobal("fetch", cloudflareFetch([]));
    expect((await post(upload)).status).toBe(401);
    state.auth = { ok: true, claims: { sub: "cust-1" } };
    const notPlatform = await post(upload);
    expect(notPlatform.status).toBe(409);
    expect((await notPlatform.json()).error).toBe("not_a_platform_site");
  });

  it("refuses a worker-hosted site for a platform front install", async () => {
    seedSite({ hosting: "worker", provider: "worker", repo: "weareheadless/alaguillotine" });
    seedEngine(state.releases);
    const upload = await artifact(false);
    vi.stubGlobal("fetch", cloudflareFetch([]));
    const response = await post(upload);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "not_a_platform_site" });
  });

  it("refuses an artifact whose bytes are not the version it names or whose provenance is wrong", async () => {
    seedSite();
    seedEngine(state.releases);
    const upload = await artifact(false);
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    vi.stubGlobal("fetch", cloudflareFetch(calls));

    const badProvenance = { ...upload, manifest: { ...upload.manifest, source: { repo: REPO, sha: COMMIT, tree: "2".repeat(40) } } };
    const provenance = await post(badProvenance);
    expect(provenance.status).toBe(400);
    expect((await provenance.json()).error).toBe("provenance_mismatch");

    const tampered = { ...upload, manifest: { ...upload.manifest, version: "000000000000" } };
    const fingerprint = await post(tampered);
    expect(fingerprint.status).toBe(400);
    expect((await fingerprint.json()).error).toBe("fingerprint_mismatch");

    const missingAsset = { ...upload, assets: {} };
    const assetSet = await post(missingAsset);
    expect(assetSet.status).toBe(400);
    expect((await assetSet.json()).error).toBe("asset_set_mismatch");
  });

  it("reports the real upload and swap transitions on the grant's release row", async () => {
    seedSite();
    seedEngine(state.releases);
    const upload = await artifact(false);
    sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, kind, source) VALUES ('rel-1', 'site-1', NULL, ?, 'main', ?, 'running', 'owner', '2026-12-22T10:00:00Z', 'release', 'container')",
      )
      .run(REPO, COMMIT);
    await database.prepare("UPDATE publish_grants SET release_id = 'rel-1' WHERE id = ?1").bind(upload.grantId).run();
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    vi.stubGlobal("fetch", cloudflareFetch(calls));

    const response = await post(upload);
    expect(response.status).toBe(200);
    const row = sqlite
      .prepare("SELECT progress_step, progress_status FROM site_releases WHERE id = 'rel-1'")
      .get() as { progress_step: string | null; progress_status: string | null };
    expect(row).toEqual({ progress_step: "swap", progress_status: "succeeded" });
  });
});

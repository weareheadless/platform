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
  r2: null as unknown as Map<string, Uint8Array>,
  r2Calls: [] as { method: string; key: string }[],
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
  verifyGatewayRequest: async () => state.auth!,
}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: { SITE_RELEASES: state.releases } }),
}));

import { POST as frontPost } from "@/app/api/internal/site-front/route";
import {
  blake3RawId,
  frontAssetV1Id,
  frontFingerprint,
  packageFront,
  type FrontManifest,
  type FrontReleaseEntry,
} from "@platform/sites";
import { issuePublishGrant, readPublishGrant } from "@/lib/publish-grants";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const COMMIT = "3f786850e387550fdab836ed7e6dc881de23001b";
const TREE = "9b2b1a3f4c5d6e7f8091a2b3c4d5e6f708192a3b";
const REPO = "weareheadless/site-1-site";
const ENGINE = "ffedbf761b99";
const ACCOUNT = "a56e5e6ad51b52baa84d4c88a26c2161";
const BUCKET = "wh-site-site-1-media";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let database: ReturnType<typeof testDatabase>["database"];

function bucket(): Bucket {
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

function seedSite(): void {
  seedCustomer(sqlite, "cust-1");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, code_repo, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture', 'https://site-1.weareheadless.site', 'ready', 'emdash', 'platform', NULL, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(REPO);
}

async function buildFront() {
  const root = await mkdtemp(join(tmpdir(), "site-front-staged-"));
  const dist = join(root, "dist");
  await mkdir(join(dist, "server"), { recursive: true });
  await mkdir(join(dist, "client", "_front"), { recursive: true });
  await writeFile(join(dist, "server", "entry.mjs"), "export default { fetch() { return new Response('ok'); } };\n");
  await writeFile(join(dist, "client", "_front", "app.css"), ".a{color:red}\n");
  await writeFile(join(dist, "content-contract.txt"), "content-v1\n");
  await writeFile(join(dist, "site-standard.txt"), "1\n");
  const packaged = await packageFront({ dist, source: { repo: REPO, sha: COMMIT, tree: TREE } });
  const assetBytes = await readFile(packaged.assets["/_front/app.css"]!.file!);
  const blobId = blake3RawId(new Uint8Array(assetBytes));
  const version = await frontFingerprint(packaged.modules, { "/_front/app.css": { id: blobId } });
  const entries: FrontReleaseEntry[] = [
    {
      path: "/_front/app.css",
      id: blobId,
      scheme: "blake3-raw",
      size: assetBytes.byteLength,
      contentType: "text/css",
    },
  ];
  const manifest = {
    ...packaged.manifest,
    version,
    assets: {},
    staged: { version: 1, entries },
  };
  return { packaged, assetBytes, blobId, version, entries, manifest };
}

function metaOf(id: string, size: number): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ id, size, uploadedAt: "2026-12-18T00:00:00.000Z" }));
}

async function upload(dryRun = false) {
  const built = await buildFront();
  const grant = await issuePublishGrant(database, { tenant: "cust-1", siteId: "site-1", commit: COMMIT, dryRun });
  state.r2 = new Map([[`assets-meta/${built.blobId}.json`, metaOf(built.blobId, built.assetBytes.byteLength)]]);
  state.r2Calls = [];
  const body = {
    grantId: grant.id,
    repository: REPO,
    commit: COMMIT,
    tree: TREE,
    manifest: built.manifest as unknown as FrontManifest,
    modules: Buffer.from(gzipSync(Buffer.from(JSON.stringify(built.packaged.modules), "utf8"))).toString("base64"),
    assets: {},
  };
  return { ...built, grant, body };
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

function cloudflareFetch(calls: Array<{ method: string; path: string; body: string | null }>) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const rawBody = init?.body;
    const body = typeof rawBody === "string" ? rawBody : rawBody == null ? null : rawBody instanceof FormData ? "[form]" : "[binary]";
    const cfPath = url.pathname.replace(/^\/client\/v4/, "");
    calls.push({ method, path: url.hostname === "api.cloudflare.com" ? cfPath : url.pathname, body: body || null });
    if (url.hostname === "api.github.com") {
      if (url.pathname === `/repos/${REPO}/git/commits/${COMMIT}`) {
        return new Response(JSON.stringify({ sha: COMMIT, tree: { sha: TREE } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }
    if (url.hostname === "api.cloudflare.com") {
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
      const r2Base = `/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects/`;
      if (cfPath.startsWith(r2Base)) {
        const key = cfPath
          .slice(r2Base.length)
          .split("/")
          .map((part) => decodeURIComponent(part))
          .join("/");
        state.r2Calls.push({ method, key });
        if (method === "GET") {
          const value = state.r2.get(key);
          return value ? new Response(new TextDecoder().decode(value), { status: 200 }) : new Response(null, { status: 404 });
        }
        if (method === "PUT") {
          const raw = rawBody;
          const bytes =
            raw instanceof Uint8Array
              ? raw
              : typeof raw === "string"
                ? new TextEncoder().encode(raw)
                : new Uint8Array(await new Response(raw as BodyInit).arrayBuffer());
          state.r2.set(key, bytes);
          return Response.json({ success: true, result: {} });
        }
        if (method === "HEAD") {
          const value = state.r2.get(key);
          return value ? new Response(null, { status: 200, headers: { "content-length": String(value.byteLength) } }) : new Response(null, { status: 404 });
        }
      }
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
  state.r2 = new Map();
  state.r2Calls = [];
  env.clear();
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  env.set("GITHUB_CODE_TOKEN", "github-code-fixture");
  env.set("CLOUDFLARE_SITES_TOKEN", "cf-sites-fixture");
  env.set("CLOUDFLARE_ACCOUNT_ID", ACCOUNT);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/internal/site-front with a staged manifest", () => {
  it("checks blob presence against the metadata index, installs, and writes the release record and current state", async () => {
    seedSite();
    seedEngine(state.releases);
    const fixture = await upload(false);
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    vi.stubGlobal("fetch", cloudflareFetch(calls));

    const response = await post(fixture.body);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      siteId: "site-1",
      version: fixture.version,
      stored: true,
      installed: true,
      dryRun: false,
      url: "https://site-1.weareheadless.site",
    });

    // Presence was checked from metadata, never by reading the blob object itself.
    expect(state.r2Calls).toContainEqual({ method: "GET", key: `assets-meta/${fixture.blobId}.json` });
    expect(state.r2Calls.some((call) => call.key === `assets/${fixture.blobId}`)).toBe(false);

    const record = JSON.parse(new TextDecoder().decode(state.r2.get(`assets-releases/${fixture.version}.json`)));
    expect(record.version).toBe(fixture.version);
    expect(record.references).toEqual([fixture.blobId]);
    expect(record.manifest.entries).toEqual([{ path: "/_front/app.css", id: fixture.blobId, scheme: "blake3-raw", size: fixture.assetBytes.byteLength, contentType: "text/css" }]);
    const current = JSON.parse(new TextDecoder().decode(state.r2.get("assets-state/current.json")));
    expect(current.front).toBe(fixture.version);
    expect(calls.some((call) => call.method === "PUT" && call.path.includes("/scripts/wh-site-site-1"))).toBe(true);
    expect((await readPublishGrant(database, fixture.grant.id))?.status).toBe("issued");
  });

  it("a dry-run checks presence and stores the artifact but writes no release record, state or Worker", async () => {
    seedSite();
    seedEngine(state.releases);
    const fixture = await upload(true);
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    vi.stubGlobal("fetch", cloudflareFetch(calls));

    const response = await post(fixture.body);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, stored: true, installed: false, dryRun: true, url: null });
    expect(state.r2Calls).toContainEqual({ method: "GET", key: `assets-meta/${fixture.blobId}.json` });
    expect(state.r2Calls.filter((call) => call.method === "PUT")).toEqual([]);
    expect(state.r2.has(`assets-releases/${fixture.version}.json`)).toBe(false);
    expect(state.r2.has("assets-state/current.json")).toBe(false);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("refuses a missing or resized blob and installs nothing", async () => {
    seedSite();
    seedEngine(state.releases);
    const fixture = await upload(false);
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    vi.stubGlobal("fetch", cloudflareFetch(calls));

    state.r2.delete(`assets-meta/${fixture.blobId}.json`);
    const missing = await post(fixture.body);
    expect(missing.status).toBe(409);
    expect((await missing.json()).error).toBe("staged_asset_missing");
    expect(state.releases.puts).toEqual([]);
    expect(state.r2Calls.filter((call) => call.method === "PUT")).toEqual([]);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);

    state.r2.set(`assets-meta/${fixture.blobId}.json`, metaOf(fixture.blobId, fixture.assetBytes.byteLength + 1));
    const resized = await post(fixture.body);
    expect(resized.status).toBe(409);
    expect((await resized.json()).error).toBe("staged_asset_size_mismatch");
    expect(state.releases.puts).toEqual([]);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    expect((await readPublishGrant(database, fixture.grant.id))?.status).toBe("issued");
  });

  it("refuses a manifest that reuses a front-asset-v1 id as a blob id, a truncated id, or a mixed entry", async () => {
    seedSite();
    seedEngine(state.releases);
    const fixture = await upload(false);
    const calls: Array<{ method: string; path: string; body: string | null }> = [];
    vi.stubGlobal("fetch", cloudflareFetch(calls));
    const entry = fixture.entries[0]!;
    const frontId = frontAssetV1Id(new Uint8Array(fixture.assetBytes), "css");
    expect(frontId).not.toBe(fixture.blobId);

    const reuse = { ...fixture.body, manifest: { ...fixture.body.manifest, staged: { version: 1, entries: [{ ...entry, id: frontId }] } } };
    const reused = await post(reuse);
    expect(reused.status).toBe(400);
    expect((await reused.json()).error).toBe("invalid_staged_manifest");

    const truncated = { ...fixture.body, manifest: { ...fixture.body.manifest, staged: { version: 1, entries: [{ ...entry, id: fixture.blobId.slice(0, 32) }] } } };
    const shortened = await post(truncated);
    expect(shortened.status).toBe(400);
    expect((await shortened.json()).error).toBe("invalid_staged_manifest");

    const mixed = { ...fixture.body, manifest: { ...fixture.body.manifest, staged: { version: 1, entries: [{ ...entry, hash: frontId }] } } };
    const mixedResponse = await post(mixed);
    expect(mixedResponse.status).toBe(400);
    expect((await mixedResponse.json()).error).toBe("invalid_staged_manifest");

    expect(state.releases.puts).toEqual([]);
    expect(state.r2Calls).toEqual([]);
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });
});

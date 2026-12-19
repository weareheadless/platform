import { beforeAll, describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import {
  blake3RawId,
  frontFingerprint,
  type Cloudflare,
  type SigningJwk,
  type StagedReleaseRecord,
} from "@platform/sites";

import { SiteAssetOpsError, gcSiteStagedAssets, rollbackSiteFront } from "@/lib/site-assets-ops";
import type { D1Database } from "@/lib/d1";

const enc = (text: string) => new TextEncoder().encode(text);
const blobId = (name: string) => blake3RawId(enc(`bytes-${name}`));

const ACCOUNT = "a56e5e6ad51b52baa84d4c88a26c2161";
const BUCKET = "wh-site-site-1-media";
const SITE_URL = "https://site-1.weareheadless.site";
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-18T12:00:00Z");

let jwk: SigningJwk;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const exported = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Record<string, unknown>;
  jwk = { ...exported, kid: "ops-test-kid" } as unknown as SigningJwk;
});

type R2World = {
  objects: Map<string, Uint8Array>;
  modified: Map<string, number>;
  aborted: string[];
  blobReads: string[];
  fetcher: typeof fetch;
};

function r2World(seed: Record<string, Uint8Array | { bytes: Uint8Array; modifiedMs: number }>): R2World {
  const objects = new Map<string, Uint8Array>();
  const modified = new Map<string, number>();
  for (const [key, value] of Object.entries(seed)) {
    if (value instanceof Uint8Array) {
      objects.set(key, value);
      modified.set(key, NOW - 30 * DAY);
    } else {
      objects.set(key, value.bytes);
      modified.set(key, value.modifiedMs);
    }
  }
  const world: R2World = { objects, modified, aborted: [], blobReads: [], fetcher: undefined as unknown as typeof fetch };
  world.fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.origin === SITE_URL && url.pathname === "/wh-site-assets/multipart") {
      const auth = new Headers(init?.headers).get("x-weareheadless-auth");
      if (!auth) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
      const body = JSON.parse(String(init?.body ?? "{}")) as { key?: string; uploadId?: string };
      if (url.searchParams.get("action") === "abort" && body.uploadId) world.aborted.push(body.uploadId);
      return Response.json({ ok: true, aborted: true });
    }
    if (url.hostname === "api.cloudflare.com") {
      const base = `/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects`;
      if (url.pathname === base && method === "GET") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const result = [...objects.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, bytes]) => ({
            key,
            size: bytes.byteLength,
            last_modified: new Date(modified.get(key) ?? NOW).toISOString(),
          }));
        return Response.json({ success: true, result, result_info: { is_truncated: false } });
      }
      if (url.pathname.startsWith(`${base}/`)) {
        const key = url.pathname
          .slice(base.length + 1)
          .split("/")
          .map((part) => decodeURIComponent(part))
          .join("/");
        if (method === "GET") {
          if (key.startsWith("assets/")) world.blobReads.push(key);
          const bytes = objects.get(key);
          return bytes ? new Response(new TextDecoder().decode(bytes), { status: 200 }) : new Response(null, { status: 404 });
        }
        if (method === "PUT") {
          const raw = init?.body;
          const bytes =
            raw instanceof Uint8Array
              ? raw
              : typeof raw === "string"
                ? new TextEncoder().encode(raw)
                : new Uint8Array(await new Response(raw as BodyInit).arrayBuffer());
          objects.set(key, bytes);
          modified.set(key, NOW);
          return Response.json({ success: true, result: {} });
        }
        if (method === "DELETE") {
          const existed = objects.delete(key);
          return new Response(null, { status: existed ? 200 : 404 });
        }
        if (method === "HEAD") {
          const bytes = objects.get(key);
          return bytes ? new Response(null, { status: 200, headers: { "content-length": String(bytes.byteLength) } }) : new Response(null, { status: 404 });
        }
      }
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  }) as typeof fetch;
  return world;
}

const release = (version: string, ageMs: number, refs: string[]): StagedReleaseRecord => ({
  version,
  installedAt: new Date(NOW - ageMs).toISOString(),
  references: refs,
  manifest: { version: 1, entries: [] },
});

describe("staged asset GC", () => {
  it("keeps the current release and last ten, deletes old unreferenced blobs with their metadata, and aborts stale uploads", async () => {
    // cur + the last ten by installedAt: r1..r10 kept, r11/r12 dropped.
    const currentVersion = "c".repeat(12);
    const worldSeed: Record<string, Uint8Array | { bytes: Uint8Array; modifiedMs: number }> = {
      "assets-state/current.json": enc(JSON.stringify({ front: currentVersion, installedAt: new Date(NOW - 100 * DAY).toISOString() })),
      [`assets-releases/${currentVersion}.json`]: enc(
        JSON.stringify({ ...release(currentVersion, 100 * DAY, [blobId("cur")]), front: currentVersion }),
      ),
    };
    for (let index = 1; index <= 12; index += 1) {
      const version = index.toString(16).padStart(12, "b");
      const record = release(version, index * DAY, [blobId(String(index))]);
      worldSeed[`assets-releases/${version}.json`] = enc(JSON.stringify(record));
    }
    for (const name of ["cur", "1", "10", "11", "12", "orphan-old", "orphan-young"]) {
      const id = blobId(name);
      const bytes = enc(`bytes-${name}`);
      const modifiedMs = name === "orphan-young" ? NOW - 2 * DAY : NOW - 30 * DAY;
      worldSeed[`assets/${id}`] = { bytes, modifiedMs };
      worldSeed[`assets-meta/${id}.json`] = { bytes: enc(JSON.stringify({ id, size: bytes.byteLength, uploadedAt: new Date(modifiedMs).toISOString() })), modifiedMs };
    }
    const oldSession = {
      id: "old-upload",
      key: "assets/old-upload",
      uploadId: "remote-old",
      size: 20,
      partSize: 10,
      partCount: 2,
      createdAt: new Date(NOW - 25 * 60 * 60 * 1000).toISOString(),
    };
    const freshSession = {
      id: "fresh-upload",
      key: "assets/fresh-upload",
      uploadId: "remote-fresh",
      size: 20,
      partSize: 10,
      partCount: 2,
      createdAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
    };
    worldSeed["assets-uploads/old-upload.json"] = enc(JSON.stringify(oldSession));
    worldSeed["assets-uploads/fresh-upload.json"] = enc(JSON.stringify(freshSession));
    const world = r2World(worldSeed);

    const result = await gcSiteStagedAssets({
      account: { accountId: ACCOUNT, apiToken: "cf-token" },
      signingJwk: jwk,
      siteId: "site-1",
      nowMs: NOW,
      fetcher: world.fetcher,
    });

    expect(result.keepReleases).toContain(currentVersion);
    const deleted = [blobId("11"), blobId("12"), blobId("orphan-old")].sort();
    expect([...result.deletedBlobs].sort()).toEqual(deleted);
    expect(world.objects.has(`assets/${blobId("11")}`)).toBe(false);
    expect(world.objects.has(`assets-meta/${blobId("11")}.json`)).toBe(false);
    expect(world.objects.has(`assets/${blobId("orphan-old")}`)).toBe(false);
    expect(world.objects.has(`assets-meta/${blobId("orphan-old")}.json`)).toBe(false);
    expect(world.objects.has(`assets/${blobId("cur")}`)).toBe(true);
    expect(world.objects.has(`assets/${blobId("orphan-young")}`)).toBe(true);
    expect(world.aborted).toEqual(["remote-old"]);
    expect(world.objects.has("assets-uploads/old-upload.json")).toBe(false);
    expect(world.objects.has("assets-uploads/fresh-upload.json")).toBe(true);
    expect(result.abortedUploads).toEqual(["old-upload"]);
  });
});

describe("front rollback", () => {
  it("reinstalls an earlier front without re-uploading blobs, and refuses when a blob is missing", async () => {
    const modules = { "front/entry.mjs": "export default { fetch() { return new Response('ok'); } };\n" };
    const blobBytes = enc("staged css bytes");
    const blobId = blake3RawId(blobBytes);
    const stagedEntries = [{ path: "/_front/app.css", id: blobId, scheme: "blake3-raw" as const, size: blobBytes.byteLength, contentType: "text/css" }];
    const target = await frontFingerprint(modules, { "/_front/app.css": { hash: blobId } });
    const current = "c".repeat(12);
    const ENGINE = "ffedbf761b99";
    const releases = new Map<string, Uint8Array>();
    releases.set(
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
    releases.set(`releases/${ENGINE}/modules.json.gz`, new Uint8Array(gzipSync(Buffer.from(JSON.stringify({ "index.mjs": "export default { fetch() {} };\n" })))));
    const frontManifest = {
      version: target,
      createdAt: "2026-12-17T00:00:00.000Z",
      contract: "content-v1",
      assets: {},
      staged: { version: 1, entries: stagedEntries },
      designs: {},
    };
    releases.set(`fronts/${target}/manifest.json`, enc(JSON.stringify(frontManifest)));
    releases.set(`fronts/${target}/modules.json.gz`, new Uint8Array(gzipSync(Buffer.from(JSON.stringify(modules)))));
    const store = {
      async get(key: string) {
        const value = releases.get(key);
        return value ? { arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer } : null;
      },
      async put() {
        return {};
      },
    };

    const seed = () => ({
      "assets-state/current.json": enc(JSON.stringify({ front: current, installedAt: new Date(NOW).toISOString() })),
      [`assets-releases/${target}.json`]: enc(
        JSON.stringify({
          version: target,
          installedAt: new Date(NOW - 2 * DAY).toISOString(),
          references: [blobId],
          manifest: { version: 1, entries: stagedEntries },
          front: target,
        }),
      ),
      [`assets-releases/${current}.json`]: enc(
        JSON.stringify({
          version: current,
          installedAt: new Date(NOW).toISOString(),
          references: [],
          manifest: { version: 1, entries: [] },
          front: current,
        }),
      ),
      [`assets-meta/${blobId}.json`]: enc(JSON.stringify({ id: blobId, size: blobBytes.byteLength, uploadedAt: "x" })),
      [`assets/${blobId}`]: blobBytes,
    });

    const cfCalls: { method: string; path: string }[] = [];
    const cf = {
      async call(method: string, path: string) {
        cfCalls.push({ method, path });
        if (method === "GET" && path.endsWith("/settings")) {
          return {
            bindings: [
              { name: "ENGINE_VERSION", type: "plain_text", text: ENGINE },
              { name: "FRONT_VERSION", type: "plain_text", text: current },
            ],
          };
        }
        if (method === "GET" && path.startsWith("/d1/database")) {
          return [{ uuid: "db-1", name: "wh-site-site-1" }];
        }
        if (method === "POST" && path.endsWith("/assets-upload-session")) return { jwt: "jwt", buckets: [] };
        if (method === "PUT") return { id: "wh-site-site-1" };
        throw new Error(`unexpected ${method} ${path}`);
      },
      async withJwt() {
        throw new Error("no assets to upload");
      },
    } as unknown as Cloudflare;

    const world = r2World(seed());
    const result = await rollbackSiteFront({
      database: {} as D1Database,
      account: { accountId: ACCOUNT, apiToken: "cf-token" },
      cf,
      releases: store as never,
      signingJwk: jwk,
      siteId: "site-1",
      fetcher: world.fetcher,
    });
    expect(result).toEqual({ ok: true, siteId: "site-1", from: current, front: target });
    expect(cfCalls.filter((call) => call.method === "PUT" && call.path.includes("/scripts/wh-site-site-1"))).toHaveLength(1);
    expect(JSON.parse(new TextDecoder().decode(world.objects.get("assets-state/current.json"))).front).toBe(target);
    // Blobs are still in R2 and were never read or written during rollback.
    expect(world.blobReads).toEqual([]);
    expect([...world.objects.keys()].filter((key) => key.startsWith("assets/"))).toEqual([`assets/${blobId}`]);

    // A missing blob metadata entry refuses rollback before any Worker upload.
    const missingWorld = r2World(
      Object.fromEntries(Object.entries(seed()).filter(([key]) => !key.startsWith("assets-meta/"))),
    );
    cfCalls.length = 0;
    let failure: SiteAssetOpsError | null = null;
    try {
      await rollbackSiteFront({
        database: {} as D1Database,
        account: { accountId: ACCOUNT, apiToken: "cf-token" },
        cf,
        releases: store as never,
        signingJwk: jwk,
        siteId: "site-1",
        fetcher: missingWorld.fetcher,
      });
    } catch (error) {
      failure = error as SiteAssetOpsError;
    }
    expect(failure?.status).toBe(409);
    expect(failure?.code).toBe("staged_asset_missing");
    expect(cfCalls.some((call) => call.method === "PUT")).toBe(false);
  });
});

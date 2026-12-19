import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  blake3RawId,
  MAX_SINGLE_UPLOAD_BYTES,
  SITE_STAGING_MAX_CONCURRENT,
  SITE_STAGING_RATE_LIMIT,
  type SigningJwk,
} from "@platform/sites";

import {
  SiteAssetsError,
  abortMultipartUpload,
  checkStagingRate,
  completeMultipartUpload,
  enterStagingUpload,
  headStagedAsset,
  missingStagedAssets,
  putStagedAssetSingle,
  resetStagingLimits,
  startMultipartUpload,
  uploadMultipartPart,
  type SiteAssetsDeps,
} from "@/lib/site-assets";
import { readStagedBytes } from "@/lib/site-staged-bytes";
import { testDatabase } from "./fixtures/fake-d1";

const ACCOUNT = "a56e5e6ad51b52baa84d4c88a26c2161";
const BUCKET = "wh-site-site-1-media";
const SITE_URL = "https://site-1.weareheadless.site";

let jwk: SigningJwk;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const exported = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Record<string, unknown>;
  jwk = { ...exported, kid: "test-kid" } as unknown as SigningJwk;
});

type World = {
  objects: Map<string, Uint8Array>;
  listCalls: number;
  remoteUploads: Map<string, { key: string; parts: Map<number, Uint8Array>; aborted: boolean }>;
  partCalls: number;
  fetcher: typeof fetch;
};

async function readBody(init: RequestInit | undefined): Promise<Uint8Array> {
  const body = init?.body;
  if (!body) return new Uint8Array();
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string") return new TextEncoder().encode(body);
  return new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
}

function makeWorld(): World {
  const objects = new Map<string, Uint8Array>();
  const remoteUploads = new Map<string, { key: string; parts: Map<number, Uint8Array>; aborted: boolean }>();
  const world: World = { objects, listCalls: 0, remoteUploads, partCalls: 0, fetcher: undefined as unknown as typeof fetch };
  let uploadCounter = 0;

  world.fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.hostname === "api.cloudflare.com") {
      const base = `/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects`;
      if (url.pathname === base && method === "GET") {
        world.listCalls += 1;
        const prefix = url.searchParams.get("prefix") ?? "";
        const items = [...objects.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, bytes]) => ({ key, size: bytes.byteLength, last_modified: new Date().toISOString() }));
        return Response.json({ success: true, result: items, result_info: { is_truncated: false } });
      }
      if (url.pathname.startsWith(`${base}/`)) {
        const key = url.pathname
          .slice(base.length + 1)
          .split("/")
          .map((part) => decodeURIComponent(part))
          .join("/");
        if (method === "PUT") {
          const bytes = await readBody(init);
          objects.set(key, bytes);
          return new Response(null, { status: 200 });
        }
        if (method === "GET") {
          const bytes = objects.get(key);
          if (!bytes) return new Response(null, { status: 404 });
          return new Response(bytes, { status: 200 });
        }
        if (method === "HEAD") {
          const bytes = objects.get(key);
          if (!bytes) return new Response(null, { status: 404 });
          return new Response(null, { status: 200, headers: { "content-length": String(bytes.byteLength) } });
        }
        if (method === "DELETE") {
          const existed = objects.delete(key);
          return new Response(null, { status: existed ? 200 : 404 });
        }
      }
    }

    if (url.origin === SITE_URL && url.pathname === "/wh-site-assets/multipart") {
      const auth = new Headers(init?.headers).get("x-weareheadless-auth");
      if (!auth || auth.split(".").length !== 3) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
      const action = url.searchParams.get("action");
      if (action === "create") {
        const body = JSON.parse(new TextDecoder().decode(await readBody(init))) as { key: string };
        const uploadId = `upload-${++uploadCounter}`;
        remoteUploads.set(uploadId, { key: body.key, parts: new Map(), aborted: false });
        return Response.json({ ok: true, uploadId, key: body.key });
      }
      if (action === "part") {
        const uploadId = url.searchParams.get("uploadId") ?? "";
        const partNumber = Number(url.searchParams.get("partNumber"));
        const upload = remoteUploads.get(uploadId);
        if (!upload) return Response.json({ error: "missing" }, { status: 404 });
        world.partCalls += 1;
        const bytes = await readBody(init);
        upload.parts.set(partNumber, bytes);
        return Response.json({
          ok: true,
          partNumber,
          etag: `etag-${partNumber}-${bytes.byteLength}`,
          size: bytes.byteLength,
        });
      }
      if (action === "complete") {
        const body = JSON.parse(new TextDecoder().decode(await readBody(init))) as {
          key: string;
          uploadId: string;
          parts: { partNumber: number; etag: string }[];
        };
        const upload = remoteUploads.get(body.uploadId);
        if (!upload) return Response.json({ error: "missing" }, { status: 404 });
        const chunks = [...upload.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, bytes]) => bytes);
        const total = chunks.reduce((sum, bytes) => sum + bytes.byteLength, 0);
        const assembled = new Uint8Array(total);
        let offset = 0;
        for (const bytes of chunks) {
          assembled.set(bytes, offset);
          offset += bytes.byteLength;
        }
        objects.set(body.key, assembled);
        return Response.json({ ok: true, size: total });
      }
      if (action === "abort") {
        const body = JSON.parse(new TextDecoder().decode(await readBody(init))) as { uploadId: string };
        const upload = remoteUploads.get(body.uploadId);
        if (upload) upload.aborted = true;
        return Response.json({ ok: true, aborted: true });
      }
      return Response.json({ error: "unknown_action" }, { status: 400 });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  }) as typeof fetch;
  return world;
}

let world: World;
let deps: SiteAssetsDeps;

beforeEach(() => {
  resetStagingLimits();
  world = makeWorld();
  deps = {
    account: { accountId: ACCOUNT, apiToken: "cf-token" },
    database: testDatabase().database,
    siteId: "site-1",
    jwk,
    fetcher: world.fetcher,
    now: () => Date.parse("2026-12-18T12:00:00Z"),
  };
});

async function errorOf(fn: () => Promise<unknown>): Promise<SiteAssetsError> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SiteAssetsError);
    return error as SiteAssetsError;
  }
  throw new Error("expected a SiteAssetsError");
}

function request(method: string, body?: Uint8Array, headers: Record<string, string> = {}): Request {
  return new Request("https://platform.test/api/internal/site-assets/site-1/x", {
    method,
    headers,
    ...(body ? { body } : {}),
  });
}

function seedPresent(id: string, bytes: Uint8Array): void {
  world.objects.set(`assets/${id}`, bytes);
  world.objects.set(
    `assets-meta/${id}.json`,
    new TextEncoder().encode(JSON.stringify({ id, size: bytes.byteLength, uploadedAt: "2026-12-18T00:00:00Z" })),
  );
}

describe("HEAD presence", () => {
  it("answers present only when both the blob and its metadata index entry agree on size", async () => {
    const bytes = new TextEncoder().encode("staged bytes");
    const id = blake3RawId(bytes);
    expect(await headStagedAsset(deps, id)).toEqual({ present: false });

    seedPresent(id, bytes);
    expect(await headStagedAsset(deps, id)).toEqual({ present: true, size: bytes.byteLength });

    world.objects.set(`assets-meta/${id}.json`, new TextEncoder().encode(JSON.stringify({ id, size: 999, uploadedAt: "x" })));
    expect(await headStagedAsset(deps, id)).toEqual({ present: false });
    world.objects.delete(`assets/${id}`);
    world.objects.set(`assets-meta/${id}.json`, new TextEncoder().encode(JSON.stringify({ id, size: bytes.byteLength })));
    expect(await headStagedAsset(deps, id)).toEqual({ present: false });
  });

  it("falls back to the object list when the R2 REST API refuses HEAD with 405", async () => {
    const bytes = new TextEncoder().encode("staged bytes");
    const id = blake3RawId(bytes);
    seedPresent(id, bytes);
    const base = world.fetcher;
    deps.fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.hostname === "api.cloudflare.com" && url.pathname.includes("/objects/assets/") && (init?.method ?? "GET").toUpperCase() === "HEAD") {
        return new Response(null, { status: 405 });
      }
      return base(input, init);
    }) as typeof fetch;
    expect(await headStagedAsset(deps, id)).toEqual({ present: true, size: bytes.byteLength });
  });
});

describe("single streamed PUT", () => {
  it("streams, hashes while storing, writes metadata and is idempotent", async () => {
    const bytes = new TextEncoder().encode("a small world blob");
    const id = blake3RawId(bytes);
    const result = await putStagedAssetSingle(deps, id, request("PUT", bytes, { "content-length": String(bytes.byteLength) }));
    expect(result).toEqual({ ok: true, id, size: bytes.byteLength, alreadyPresent: false });
    expect(world.objects.get(`assets/${id}`)).toEqual(bytes);
    const meta = JSON.parse(new TextDecoder().decode(world.objects.get(`assets-meta/${id}.json`)));
    expect(meta).toMatchObject({ id, size: bytes.byteLength });

    const again = await putStagedAssetSingle(deps, id, request("PUT", bytes));
    expect(again).toEqual({ ok: true, id, size: bytes.byteLength, alreadyPresent: true });
  });

  it("rejects a hash mismatch and deletes the bad object", async () => {
    const expected = new TextEncoder().encode("expected bytes");
    const wrong = new TextEncoder().encode("different bytes");
    const id = blake3RawId(expected);
    const error = await errorOf(() => putStagedAssetSingle(deps, id, request("PUT", wrong)));
    expect(error.status).toBe(422);
    expect(error.code).toBe("hash_mismatch");
    expect(world.objects.has(`assets/${id}`)).toBe(false);
    expect(world.objects.has(`assets-meta/${id}.json`)).toBe(false);
  });

  it("refuses an over-limit blob with multipart_required before streaming", async () => {
    const id = blake3RawId(new TextEncoder().encode("x"));
    const error = await errorOf(() =>
      putStagedAssetSingle(deps, id, request("PUT", new Uint8Array(4), { "content-length": String(MAX_SINGLE_UPLOAD_BYTES + 1) })),
    );
    expect(error.status).toBe(413);
    expect(error.code).toBe("multipart_required");
  });
});

describe("multipart", () => {
  it("resumes from the stored session, uploads only missing parts, and completes after whole-object verification", async () => {
    const bytes = new TextEncoder().encode("0123456789abcdefghijklmn"); // 24 bytes
    const id = blake3RawId(bytes);
    const started = await startMultipartUpload(deps, id, { size: bytes.byteLength });
    expect(started.ok).toBe(true);
    expect(started.partCount).toBe(1);
    expect(started.resume).toBe(false);

    // Pretend the protocol uses 10-byte parts and only part 1 landed before the interruption.
    const session = JSON.parse(new TextDecoder().decode(world.objects.get(`assets-uploads/${id}.json`)));
    world.objects.set(
      `assets-uploads/${id}.json`,
      new TextEncoder().encode(JSON.stringify({ ...session, partSize: 10, partCount: 3, parts: [] })),
    );
    const part1 = await uploadMultipartPart(
      deps,
      id,
      request("PUT", bytes.subarray(0, 10), { "content-length": "10" }),
      new URLSearchParams({ uploadId: started.uploadId, partNumber: "1" }),
    );
    expect(part1.size).toBe(10);

    // A new start call resumes and reports the uploaded part.
    const resumed = await startMultipartUpload(deps, id, { size: bytes.byteLength });
    expect(resumed.resume).toBe(true);
    expect(resumed.uploadId).toBe(started.uploadId);
    expect(resumed.parts.map((part) => part.partNumber)).toEqual([1]);
    expect(world.partCalls).toBe(1);

    await uploadMultipartPart(
      deps,
      id,
      request("PUT", bytes.subarray(10, 20), { "content-length": "10" }),
      new URLSearchParams({ uploadId: started.uploadId, partNumber: "2" }),
    );
    await uploadMultipartPart(
      deps,
      id,
      request("PUT", bytes.subarray(20, 24), { "content-length": "4" }),
      new URLSearchParams({ uploadId: started.uploadId, partNumber: "3" }),
    );
    const completed = await completeMultipartUpload(deps, id, { uploadId: started.uploadId });
    expect(completed).toEqual({ ok: true, id, size: 24 });
    expect(world.objects.get(`assets/${id}`)).toEqual(bytes);
    expect(JSON.parse(new TextDecoder().decode(world.objects.get(`assets-meta/${id}.json`)))).toMatchObject({ id, size: 24 });
    expect(world.objects.has(`assets-uploads/${id}.json`)).toBe(false);
    expect(await headStagedAsset(deps, id)).toEqual({ present: true, size: 24 });
  });

  it("accepts the long opaque R2 multipart upload id returned by the site bucket", async () => {
    const bytes = new TextEncoder().encode("long upload id blob");
    const id = blake3RawId(bytes);
    const started = await startMultipartUpload(deps, id, { size: bytes.byteLength });
    const longId = `r2-${"x".repeat(340)}`;
    expect(longId.length).toBe(343);
    const session = JSON.parse(new TextDecoder().decode(world.objects.get(`assets-uploads/${id}.json`)));
    world.objects.set(
      `assets-uploads/${id}.json`,
      new TextEncoder().encode(JSON.stringify({ ...session, uploadId: longId, partSize: bytes.byteLength, partCount: 1, parts: [] })),
    );
    const remote = world.remoteUploads.get(started.uploadId)!;
    world.remoteUploads.delete(started.uploadId);
    world.remoteUploads.set(longId, remote);

    const part = await uploadMultipartPart(
      deps,
      id,
      request("PUT", bytes, { "content-length": String(bytes.byteLength) }),
      new URLSearchParams({ uploadId: longId, partNumber: "1" }),
    );
    expect(part.size).toBe(bytes.byteLength);
    const completed = await completeMultipartUpload(deps, id, { uploadId: longId });
    expect(completed).toEqual({ ok: true, id, size: bytes.byteLength });
    expect(world.objects.get(`assets/${id}`)).toEqual(bytes);
  });

  it("refuses an incomplete session and refused parts without completing", async () => {
    const bytes = new TextEncoder().encode("0123456789");
    const id = blake3RawId(bytes);
    const started = await startMultipartUpload(deps, id, { size: bytes.byteLength });
    const session = JSON.parse(new TextDecoder().decode(world.objects.get(`assets-uploads/${id}.json`)));
    world.objects.set(
      `assets-uploads/${id}.json`,
      new TextEncoder().encode(JSON.stringify({ ...session, partSize: 4, partCount: 3, parts: [] })),
    );
    const incomplete = await errorOf(() => completeMultipartUpload(deps, id, { uploadId: started.uploadId }));
    expect(incomplete.status).toBe(409);
    expect(incomplete.code).toBe("upload_incomplete");

    const shortPart = await errorOf(() =>
      uploadMultipartPart(
        deps,
        id,
        request("PUT", new Uint8Array(2), { "content-length": "2" }),
        new URLSearchParams({ uploadId: started.uploadId, partNumber: "1" }),
      ),
    );
    expect(shortPart.status).toBe(400);
    expect(shortPart.code).toBe("part_size_mismatch");
  });

  it("deletes the completed object when its bytes do not hash to the requested id", async () => {
    const expected = new TextEncoder().encode("the expected blob");
    const wrong = new TextEncoder().encode("the wrong blob....");
    const id = blake3RawId(expected);
    const started = await startMultipartUpload(deps, id, { size: wrong.byteLength });
    await uploadMultipartPart(
      deps,
      id,
      request("PUT", wrong, { "content-length": String(wrong.byteLength) }),
      new URLSearchParams({ uploadId: started.uploadId, partNumber: "1" }),
    );
    const error = await errorOf(() => completeMultipartUpload(deps, id, { uploadId: started.uploadId }));
    expect(error.status).toBe(422);
    expect(error.code).toBe("hash_mismatch");
    expect(world.objects.has(`assets/${id}`)).toBe(false);
    expect(world.objects.has(`assets-meta/${id}.json`)).toBe(false);
    expect(world.objects.has(`assets-uploads/${id}.json`)).toBe(false);
  });

  it("aborts the remote multipart and forgets the session", async () => {
    const bytes = new TextEncoder().encode("abort me");
    const id = blake3RawId(bytes);
    const started = await startMultipartUpload(deps, id, { size: bytes.byteLength });
    const aborted = await abortMultipartUpload(deps, id, { uploadId: started.uploadId });
    expect(aborted).toEqual({ ok: true, aborted: true });
    expect(world.remoteUploads.get(started.uploadId)?.aborted).toBe(true);
    expect(world.objects.has(`assets-uploads/${id}.json`)).toBe(false);
  });
});

describe("batch presence", () => {
  it("answers a whole publish from two listings, without a call per blob", async () => {
    const a = new TextEncoder().encode("already staged");
    const c = new TextEncoder().encode("staged at another size");
    seedPresent(blake3RawId(a), a);
    seedPresent(blake3RawId(c), c);
    world.objects.set(
      `assets-meta/${blake3RawId(c)}.json`,
      new TextEncoder().encode(JSON.stringify({ id: blake3RawId(c), size: 1, uploadedAt: "x" })),
    );
    const missingId = blake3RawId(new TextEncoder().encode("never staged"));

    const result = await missingStagedAssets(deps, [
      { id: blake3RawId(a), size: a.byteLength },
      { id: missingId, size: 12 },
      { id: blake3RawId(c), size: 999 },
      { id: missingId, size: 12 },
    ]);

    expect(result.missing).toEqual([missingId, blake3RawId(c)]);
    expect(world.listCalls).toBe(2);
  });

  it("re-uploads a blob whose metadata write never landed", async () => {
    const bytes = new TextEncoder().encode("blob without meta");
    const id = blake3RawId(bytes);
    world.objects.set(`assets/${id}`, bytes);
    const result = await missingStagedAssets(deps, [{ id, size: bytes.byteLength }]);
    expect(result.missing).toEqual([id]);
  });

  it("surfaces a rate-limited listing as busy instead of reading it as nothing staged", async () => {
    const bytes = new TextEncoder().encode("staged but throttled");
    seedPresent(blake3RawId(bytes), bytes);
    deps.fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.pathname.includes("/r2/buckets/") && url.pathname.endsWith("/objects") && (init?.method ?? "GET") === "GET") {
        return new Response(null, { status: 429, headers: { "retry-after": "5" } });
      }
      return world.fetcher(input, init);
    }) as typeof fetch;

    const error = await errorOf(() => missingStagedAssets(deps, [{ id: blake3RawId(bytes), size: bytes.byteLength }]));
    expect(error.status).toBe(429);
    expect(error.code).toBe("busy");
    expect(error.retryAfterSeconds).toBe(5);
  });

  it("resets the staged-bytes counter to the listing it just made", async () => {
    const first = new TextEncoder().encode("one");
    const second = new TextEncoder().encode("two two");
    seedPresent(blake3RawId(first), first);
    seedPresent(blake3RawId(second), second);
    await missingStagedAssets(deps, []);
    expect(await readStagedBytes(deps.database, "site-1")).toBe(first.byteLength + second.byteLength);
  });
});

describe("quota from the counter", () => {
  it("sizes the upload from the counter instead of listing the bucket again", async () => {
    const first = new TextEncoder().encode("first blob");
    await putStagedAssetSingle(deps, blake3RawId(first), request("PUT", first, { "content-length": String(first.byteLength) }));
    const listed = world.listCalls;
    const second = new TextEncoder().encode("second blob");
    await putStagedAssetSingle(deps, blake3RawId(second), request("PUT", second, { "content-length": String(second.byteLength) }));
    expect(world.listCalls).toBe(listed);
    expect(await readStagedBytes(deps.database, "site-1")).toBe(first.byteLength + second.byteLength);
  });

  it("skips presence lookups when the batch call already answered them", async () => {
    const bytes = new TextEncoder().encode("verified blob");
    const id = blake3RawId(bytes);
    seedPresent(id, bytes);
    // `verified` means the caller already knows the blob is missing: the PUT is streamed, not
    // answered with `alreadyPresent`, and the metadata index is the only other write.
    const result = await putStagedAssetSingle(deps, id, request("PUT", bytes), { verified: true });
    expect(result).toEqual({ ok: true, id, size: bytes.byteLength, alreadyPresent: false });
  });
});

describe("per-site staging limits", () => {
  it("enforces the fixed rate and concurrency caps for every site", () => {
    const now = 1_000_000;
    for (let index = 0; index < SITE_STAGING_RATE_LIMIT; index += 1) checkStagingRate("site-1", now);
    let error: SiteAssetsError | null = null;
    try {
      checkStagingRate("site-1", now);
    } catch (caught) {
      error = caught as SiteAssetsError;
    }
    expect(error?.status).toBe(429);
    expect(error?.code).toBe("rate_limited");
    // A different site has its own bucket of the same fixed size.
    expect(() => checkStagingRate("site-2", now)).not.toThrow();

    resetStagingLimits();
    const releases: (() => void)[] = [];
    for (let index = 0; index < SITE_STAGING_MAX_CONCURRENT; index += 1) releases.push(enterStagingUpload("site-1"));
    let concurrencyError: SiteAssetsError | null = null;
    try {
      enterStagingUpload("site-1");
    } catch (caught) {
      concurrencyError = caught as SiteAssetsError;
    }
    expect(concurrencyError?.status).toBe(429);
    expect(concurrencyError?.code).toBe("concurrency_limited");
    releases[0]!();
    expect(() => enterStagingUpload("site-1")).not.toThrow();
  });
});

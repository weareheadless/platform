import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, it } from "node:test";

import {
  ABANDONED_UPLOAD_MS,
  BLAKE3_RAW_SCHEME,
  FRONT_ASSET_V1_SCHEME,
  GC_BLOB_MIN_AGE_MS,
  MAX_STAGED_ENTRIES,
  StagedAssetError,
  acceptsBlake3RawId,
  acceptsFrontAssetV1Id,
  blake3RawId,
  frontAssetV1Id,
  parseFrontReleaseManifestText,
  planStagedAssetGc,
  referencedBlobIds,
  releaseFingerprintAssets,
  validateFrontReleaseEntry,
  validateFrontReleaseManifest,
  verifyBlake3RawId,
  verifyFrontAssetV1Id,
} from "../src/staged-assets.ts";
import { packageFront, storeFront, validateFrontArtifact } from "../src/front-artifact.ts";
import { frontFingerprint, frontManifestFingerprintAssets, openRelease } from "../src/release.ts";

const bytes = new TextEncoder().encode("a world package file\n");

function errorCode(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof StagedAssetError, `expected StagedAssetError, got ${error}`);
    return error.code;
  }
  assert.fail("expected a refusal");
}

function entry(overrides = {}) {
  return {
    path: "/_front/world/tile.bin",
    id: blake3RawId(bytes),
    scheme: BLAKE3_RAW_SCHEME,
    size: bytes.byteLength,
    contentType: "application/octet-stream",
    ...overrides,
  };
}

describe("two identities for one file, never compared", () => {
  it("hashes one file under both schemes, the ids differ, and each verifier accepts only its own", () => {
    const raw = blake3RawId(bytes);
    const front = frontAssetV1Id(bytes, "bin");
    assert.match(raw, /^[0-9a-f]{64}$/);
    assert.match(front, /^[0-9a-f]{32}$/);
    assert.notEqual(raw, front);
    assert.equal(acceptsBlake3RawId(raw), true);
    assert.equal(acceptsFrontAssetV1Id(raw), false);
    assert.equal(acceptsBlake3RawId(front), false);
    assert.equal(acceptsFrontAssetV1Id(front), true);
    assert.equal(verifyBlake3RawId(raw), raw);
    assert.equal(verifyFrontAssetV1Id(front), front);
    assert.equal(errorCode(() => verifyBlake3RawId(front)), "invalid_id");
    assert.equal(errorCode(() => verifyFrontAssetV1Id(raw)), "invalid_id");
  });

  it("never accepts a truncated id as blake3-raw", () => {
    const truncated = blake3RawId(bytes).slice(0, 32);
    assert.equal(errorCode(() => verifyBlake3RawId(truncated)), "invalid_id");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ id: truncated }))), "invalid_id");
  });

  it("refuses a manifest that reuses a front-asset-v1 id as a blob id", () => {
    const frontId = frontAssetV1Id(bytes, "bin");
    const manifest = { version: 1, entries: [entry({ id: frontId })] };
    assert.equal(errorCode(() => validateFrontReleaseManifest(manifest)), "invalid_id");
    // The same id is accepted only when the entry says it is front-asset-v1.
    const ok = validateFrontReleaseManifest({ version: 1, entries: [entry({ id: frontId, scheme: FRONT_ASSET_V1_SCHEME })] });
    assert.equal(ok.entries[0].scheme, "front-asset-v1");
  });

  it("refuses a manifest that mixes schemes in one entry", () => {
    const raw = blake3RawId(bytes);
    const front = frontAssetV1Id(bytes, "bin");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ hash: front }))), "mixed_scheme");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ blake3: raw }))), "mixed_scheme");
    assert.equal(errorCode(() => validateFrontReleaseEntry({ ...entry({ id: front, scheme: FRONT_ASSET_V1_SCHEME }), sourceBlake3: raw })), "mixed_scheme");
    assert.equal(errorCode(() => validateFrontReleaseEntry({ ...entry(), scheme: undefined })), "invalid_scheme");
  });
});

describe("front release manifest bounds", () => {
  it("accepts a valid manifest with precompressed gzip and sourceBlake3", () => {
    const decoded = new TextEncoder().encode('{"hello":"world"}');
    const encoded = new Uint8Array(gzipSync(decoded));
    const manifest = validateFrontReleaseManifest({
      version: 1,
      entries: [
        entry({ path: "/_front/world/data.json.gz", id: blake3RawId(encoded), size: encoded.byteLength, contentType: "application/json", contentEncoding: "gzip", sourceBlake3: blake3RawId(decoded) }),
        entry({ path: "/_front/world/run.mjs", id: blake3RawId(new TextEncoder().encode("export{}")), size: 8, contentType: "application/javascript" }),
      ],
    });
    assert.equal(manifest.entries.length, 2);
    assert.deepEqual(referencedBlobIds(manifest), [manifest.entries[0].id, manifest.entries[1].id].sort());
  });

  it("refuses paths that are not normalised, under /_front/, or unique", () => {
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ path: "/_front/../secret" }))), "invalid_path");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ path: "/app.css" }))), "invalid_path");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ path: "/_front//app.css" }))), "invalid_path");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ path: "/_front/%2e%2e/app.css" }))), "invalid_path");
    const twice = { version: 1, entries: [entry(), entry()] };
    assert.equal(errorCode(() => validateFrontReleaseManifest(twice)), "duplicate_path");
  });

  it("refuses manifest text over 2 MB before parsing, and malformed JSON", () => {
    const padded = `${JSON.stringify({ version: 1, entries: [] })}${" ".repeat(2 * 1024 * 1024)}`;
    assert.equal(errorCode(() => parseFrontReleaseManifestText(padded)), "manifest_too_large");
    assert.equal(errorCode(() => parseFrontReleaseManifestText("{not json")), "invalid_manifest");
    assert.equal(parseFrontReleaseManifestText(JSON.stringify({ version: 1, entries: [] })).entries.length, 0);
  });

  it("enforces entry count, per-blob size, total release size, content types and encodings", () => {
    const many = { version: 1, entries: Array.from({ length: MAX_STAGED_ENTRIES + 1 }, (_, index) => entry({ path: `/_front/f${index}.bin` })) };
    assert.equal(errorCode(() => validateFrontReleaseManifest(many)), "too_many_entries");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ size: 129 * 1024 * 1024 }))), "blob_too_large");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ contentType: "text/x-php" }))), "invalid_content_type");
    assert.equal(errorCode(() => validateFrontReleaseEntry(entry({ contentEncoding: "brotli2" }))), "invalid_content_encoding");
    const huge = {
      version: 1,
      entries: Array.from({ length: 9 }, (_, index) => entry({ path: `/_front/h${index}.bin`, id: String(index).padStart(64, "a"), size: 128 * 1024 * 1024 })),
    };
    assert.equal(errorCode(() => validateFrontReleaseManifest(huge)), "release_too_large");
  });
});

describe("staged front artifacts and the store", () => {
  async function build() {
    const root = await mkdtemp(join(tmpdir(), "wh-staged-front-"));
    const dist = join(root, "dist");
    await mkdir(join(dist, "server"), { recursive: true });
    await mkdir(join(dist, "client", "_front"), { recursive: true });
    await writeFile(join(dist, "server", "entry.mjs"), "export default { fetch() { return new Response('ok'); } };\n");
    await writeFile(join(dist, "content-contract.txt"), "content-v1\n");
	await writeFile(join(dist, "site-standard.txt"), "1\n");
    const packaged = await packageFront({ dist, assets: {}, modules: { "front/entry.mjs": "export default { fetch() { return new Response('ok'); } };\n" }, contract: "content-v1", source: { repo: "weareheadless/site-fixture", sha: "a".repeat(40), tree: "b".repeat(40) } });
    const staged = validateFrontReleaseManifest({ version: 1, entries: [entry(), entry({ path: "/_front/world/run.mjs", id: blake3RawId(new TextEncoder().encode("export{}")), size: 8, contentType: "application/javascript" })] });
    const version = await frontFingerprint(packaged.modules, releaseFingerprintAssets(staged));
    const manifest = { ...packaged.manifest, version, assets: {}, staged };
    return { staged, version, manifest, modules: packaged.modules };
  }

  it("stores a staged front without writing its blobs to the release bucket", async () => {
    const { staged, version, manifest, modules } = await build();
    const objects = new Map();
    const writes = [];
    const store = {
      async get(key) { return objects.get(key) ?? null; },
      async put(key, body) { writes.push(key); objects.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body); },
    };
    const packaged = { version, modules, assets: {}, designs: {}, manifest };
    await validateFrontArtifact({ manifest, modules }, manifest.source);
    const result = await storeFront(store, packaged, { site: "site-1", provenance: manifest.source });
    assert.equal(result.stored, true);
    assert.ok(writes.includes(`fronts/${version}/manifest.json`));
    assert.ok(!writes.some((key) => key.startsWith("assets/")));
    const storedManifest = JSON.parse(new TextDecoder().decode(objects.get(`fronts/${version}/manifest.json`)));
    assert.equal(storedManifest.staged.entries.length, staged.entries.length);
    assert.deepEqual(frontManifestFingerprintAssets(storedManifest), releaseFingerprintAssets(staged));
  });

  it("opens a stored staged front with its fingerprint recomputed over the staged entries", async () => {
    const { version, manifest, modules } = await build();
    const objects = new Map();
    const put = (key, value) => objects.set(key, typeof value === "string" ? new TextEncoder().encode(value) : value);
    put("current.json", JSON.stringify({ version: "engine-a", front: version }));
    put("releases/engine-a/manifest.json", JSON.stringify({ version: "engine-a", contracts: ["content-v1"] }));
    put("releases/engine-a/modules.json.gz", new Uint8Array(gzipSync(Buffer.from(JSON.stringify({ "engine/entry.mjs": "export default {};\n" })))));
    put(`fronts/${version}/manifest.json`, JSON.stringify(manifest));
    put(`fronts/${version}/modules.json.gz`, new Uint8Array(gzipSync(Buffer.from(JSON.stringify(modules)))));
    const store = { async get(key) { return objects.get(key) ?? null; } };
    const release = await openRelease(store, "engine-a", version);
    assert.equal(release.manifest.front, version);
    assert.equal(release.manifest.staged.entries.length, 2);
  });
});

describe("rollback retention and GC planning", () => {
  const day = 24 * 60 * 60 * 1000;
  const now = Date.parse("2026-12-18T00:00:00Z");

  function release(version, ageDays, refs) {
    return { version, installedAt: new Date(now - ageDays * day).toISOString(), references: refs, manifest: { version: 1, entries: [] } };
  }

  it("keeps the current release and the last 10 others, and deletes unreferenced blobs only after 14 days", () => {
    const releases = Array.from({ length: 13 }, (_, index) => release(`v${index}`, index, [`blob-${index}`]));
    const plan = planStagedAssetGc({
      nowMs: now,
      currentFront: "v0",
      releases,
      blobs: [
        { id: "blob-0", lastModifiedMs: now - 100 * day },
        { id: "blob-10", lastModifiedMs: now - 100 * day },
        { id: "blob-11", lastModifiedMs: now - 100 * day },
        { id: "blob-12", lastModifiedMs: now - 100 * day },
        { id: "old-orphan", lastModifiedMs: now - GC_BLOB_MIN_AGE_MS - 1 },
        { id: "young-orphan", lastModifiedMs: now - 2 * day },
      ],
      uploads: [],
    });
    assert.deepEqual(plan.keepReleases, ["v0", "v1", "v10", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"].filter((v) => v !== "v11" && v !== "v12").sort());
    assert.equal(plan.keepBlobIds.includes("blob-0"), true);
    assert.equal(plan.keepBlobIds.includes("blob-10"), true);
    assert.equal(plan.keepBlobIds.includes("blob-11"), false);
    assert.equal(plan.keepBlobIds.includes("blob-12"), false);
    assert.deepEqual(plan.deleteBlobIds, ["blob-11", "blob-12", "old-orphan"]);
  });

  it("aborts multipart uploads idle for 24 hours and leaves younger ones alone", () => {
    const upload = (id, ageMs) => ({
      id,
      key: `assets/${id}`,
      uploadId: `up-${id}`,
      size: 20 * 1024 * 1024,
      partSize: 16 * 1024 * 1024,
      partCount: 2,
      createdAt: new Date(now - ageMs).toISOString(),
    });
    const plan = planStagedAssetGc({
      nowMs: now,
      currentFront: null,
      releases: [],
      blobs: [],
      uploads: [upload("old", ABANDONED_UPLOAD_MS + 1000), upload("fresh", ABANDONED_UPLOAD_MS - 1000)],
    });
    assert.deepEqual(plan.abortUploads.map((item) => item.id), ["old"]);
  });
});

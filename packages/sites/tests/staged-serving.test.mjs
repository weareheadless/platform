import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";

import {
  clearStagedManifestCache,
  handleStagedServing,
  isRefusedMediaPath,
  parseByteRange,
} from "../../../compose/staged.mjs";
import { blake3RawId } from "../src/staged-assets.ts";

const id = (text) => blake3RawId(new TextEncoder().encode(text));

function streamOf(bytes) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function memoryBucket(objects) {
  return {
    objects,
    async get(key, options) {
      const value = objects.get(key);
      if (!value) return null;
      let body = value;
      let range = null;
      if (options && options.range) {
        range = options.range;
        body = value.subarray(range.offset, range.offset + range.length);
      }
      return {
        size: value.byteLength,
        range,
        async text() {
          return new TextDecoder().decode(body);
        },
        body: streamOf(body),
      };
    },
    async head(key) {
      const value = objects.get(key);
      return value ? { size: value.byteLength } : null;
    },
  };
}

function makeWorld() {
  const css = new TextEncoder().encode("body{color:red}");
  const gz = new Uint8Array([31, 139, 8, 0, 1, 2, 3]);
  const mjs = new TextEncoder().encode("export{}");
  const orphan = new TextEncoder().encode("orphan");
  const idCss = id("body{color:red}");
  const idGz = id("gz-bytes");
  const idMjs = id("export{}");
  const idOrphan = id("orphan");
  assert.equal(idCss, blake3RawId(css));
  const record = {
    version: "aaaaaaaaaaaa",
    installedAt: "2026-12-18T00:00:00Z",
    references: [idCss, idGz, idMjs],
    manifest: {
      version: 1,
      entries: [
        { path: "/_front/app.css", id: idCss, scheme: "blake3-raw", size: css.byteLength, contentType: "text/css" },
        { path: "/_front/data.json.gz", id: idGz, scheme: "blake3-raw", size: gz.byteLength, contentType: "application/json", contentEncoding: "gzip" },
        { path: "/_front/run.mjs", id: idMjs, scheme: "blake3-raw", size: mjs.byteLength, contentType: "application/javascript" },
      ],
    },
  };
  const objects = new Map([
    ["assets-releases/aaaaaaaaaaaa.json", new TextEncoder().encode(JSON.stringify(record))],
    [`assets/${idCss}`, css],
    [`assets/${idGz}`, gz],
    [`assets/${idMjs}`, mjs],
    [`assets/${idOrphan}`, orphan],
  ]);
  const env = { SITE_ID: "site-1", FRONT_VERSION: "aaaaaaaaaaaa", MEDIA: memoryBucket(objects) };
  return { env, idCss, idMjs, idGz, idOrphan, css, mjs, gz, record };
}

beforeEach(() => clearStagedManifestCache());

describe("engine staged serving", () => {
  it("serves referenced blobs at /_assets/<blake3> with immutable cache and declared encoding", async () => {
    const world = makeWorld();
    const response = await handleStagedServing(new Request(`https://site.test/_assets/${world.idCss}`), world.env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/css");
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("content-length"), String(world.css.byteLength));
    assert.equal(await response.text(), "body{color:red}");

    const ext = await handleStagedServing(new Request(`https://site.test/_assets/${world.idCss}.css`), world.env);
    assert.equal(ext.status, 200);

    const encoded = await handleStagedServing(new Request(`https://site.test/_assets/${world.idGz}`), world.env);
    assert.equal(encoded.headers.get("content-encoding"), "gzip");
    assert.equal(encoded.headers.get("content-type"), "application/json");
    assert.deepEqual(new Uint8Array(await encoded.arrayBuffer()), world.gz);
  });

  it("answers 404 for a staged blob the installed manifest does not reference, on every route", async () => {
    const world = makeWorld();
    for (const path of [
      `/_assets/${world.idOrphan}`,
      `/_assets/${world.idOrphan}.bin`,
      `/_assets/${world.idCss.slice(0, 32)}`,
      "/_assets/not-a-hash",
      "/_emdash/api/media/file/assets/" + world.idOrphan,
      "/_emdash/api/media/file/%61ssets/" + world.idCss,
      "/_emdash/api/media/file/assets%2F" + world.idCss,
      "/media/assets/" + world.idCss,
    ]) {
      const response = await handleStagedServing(new Request(`https://site.test${path}`), world.env);
      assert.ok(response, `expected a response for ${path}`);
      assert.equal(response.status, 404, path);
    }
    // A front path the manifest does not map falls through to the front/engine.
    assert.equal(await handleStagedServing(new Request(`https://site.test/_front/${world.idOrphan}`), world.env), null);
    assert.equal(await handleStagedServing(new Request(`https://site.test/_front/other.css`), world.env), null);
    assert.equal(isRefusedMediaPath("/_emdash/api/media/upload-url"), false);
    assert.equal(isRefusedMediaPath("/_emdash/api/media/file/a" + world.idCss), false);
    // A public page under /media/ that is not the assets key is not refused by the guard.
    assert.equal(isRefusedMediaPath("/media/kit"), false);
    assert.equal(await handleStagedServing(new Request("https://site.test/media/kit"), world.env), null);
  });

  it("answers 404 when a manifest maps a path to a blob that is no longer in R2", async () => {
    const world = makeWorld();
    world.env.MEDIA.objects.delete(`assets/${world.idCss}`);
    const response = await handleStagedServing(new Request("https://site.test/_front/app.css"), world.env);
    assert.equal(response.status, 404);
    const asset = await handleStagedServing(new Request(`https://site.test/_assets/${world.idCss}`), world.env);
    assert.equal(asset.status, 404);
    const post = await handleStagedServing(new Request(`https://site.test/_assets/${world.idCss}`, { method: "POST" }), world.env);
    assert.equal(post.status, 405);
  });

  it("serves front paths mapped to a blob, with Range/206 and HEAD", async () => {
    const world = makeWorld();
    const front = await handleStagedServing(new Request("https://site.test/_front/run.mjs"), world.env);
    assert.equal(front.status, 200);
    assert.equal(front.headers.get("content-type"), "application/javascript");
    assert.equal(await front.text(), "export{}");

    const range = await handleStagedServing(new Request("https://site.test/_assets/" + world.idCss, { headers: { range: "bytes=5-9" } }), world.env);
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("content-range"), `bytes 5-9/${world.css.byteLength}`);
    assert.equal(range.headers.get("content-length"), "5");
    assert.equal(await range.text(), "color");

    const suffix = await handleStagedServing(new Request("https://site.test/_assets/" + world.idCss, { headers: { range: "bytes=-4" } }), world.env);
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get("content-range"), `bytes ${world.css.byteLength - 4}-${world.css.byteLength - 1}/${world.css.byteLength}`);

    const invalid = await handleStagedServing(new Request("https://site.test/_assets/" + world.idCss, { headers: { range: "bytes=999-1000" } }), world.env);
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("content-range"), `bytes */${world.css.byteLength}`);

    const head = await handleStagedServing(new Request("https://site.test/_assets/" + world.idCss, { method: "HEAD" }), world.env);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(world.css.byteLength));
    assert.equal(head.body, null);
  });

  it("answers 404 on /_assets when the installed version has no release record", async () => {
    const world = makeWorld();
    const env = { ...world.env, FRONT_VERSION: "bbbbbbbbbbbb" };
    const response = await handleStagedServing(new Request(`https://site.test/_assets/${world.idCss}`), env);
    assert.equal(response.status, 404);
    const front = await handleStagedServing(new Request("https://site.test/_front/run.mjs"), env);
    assert.equal(front, null);
  });

  it("parses byte ranges bounded to the stored size", () => {
    assert.deepEqual(parseByteRange("bytes=0-0", 10), { offset: 0, length: 1 });
    assert.deepEqual(parseByteRange("bytes=8-", 10), { offset: 8, length: 2 });
    assert.deepEqual(parseByteRange("bytes=-3", 10), { offset: 7, length: 3 });
    assert.equal(parseByteRange("bytes=10-", 10), "invalid");
    assert.equal(parseByteRange("bytes=5-1", 10), "invalid");
    assert.equal(parseByteRange("items=0-1", 10), "invalid");
  });
});

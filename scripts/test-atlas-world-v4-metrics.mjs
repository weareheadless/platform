#!/usr/bin/env node
/**
 * Focused Atlas V4 tile transfer/body/decode metric checks — Node only, no Chromium/browser.
 *
 * The worker must distinguish:
 *  - wireBytes: actual tile transfer bytes (Content-Length when present; raw body when no
 *    Content-Encoding; null when a transport-decoded response exposes no length so main falls
 *    back to the manifest's expected compressed tile bytes);
 *  - bodyBytes: response body bytes after browser content-decoding (what `res.body` yields);
 *  - rawBytes: bundle bytes after the worker's own gunzip.
 *
 *   node scripts/test-atlas-world-v4-metrics.mjs
 */
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const sourcePin = JSON.parse(readFileSync(new URL("../front/vendor/atlas-world-v4/PIN.json", import.meta.url), "utf8"));
const workerPath = new URL(`../front/vendor/atlas-world-v4/${sourcePin.version}/runtime/worker.mjs`, import.meta.url).pathname;
const version = "vtest";
const key = "0_0";

function emptyMesh() {
	const desc = { kind: "Float32Array", length: 0, offset: 0 };
	const idx = { kind: "Uint16Array", length: 0, offset: 0 };
	return { position: desc, normal: desc, color: desc, index: idx };
}
function makeRawBundle() {
	const header = {
		schema: "atlas-v4-city-bundle/1",
		version,
		sector: [0, 0],
		meshes: { buildings: emptyMesh(), roads: emptyMesh() },
		treeGroups: [],
		forest: { count: 0 },
	};
	const headerText = JSON.stringify(header);
	const headerLen = Buffer.byteLength(headerText, "utf8");
	const pad = (4 - (headerLen % 4)) % 4;
	const buf = Buffer.alloc(16 + headerLen + pad);
	buf.write("ATLASCT1", 0, "ascii");
	buf.writeUInt32LE(headerLen, 8);
	buf.writeUInt32LE(0, 12);
	buf.write(headerText, 16, "utf8");
	return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

let resolveResult = null;
globalThis.self = {
	postMessage(message) {
		if (resolveResult) resolveResult(message);
	},
	onmessage: null,
};
let nextFetch = null;
globalThis.fetch = async (url, opts) => {
	if (!nextFetch) throw new Error("unexpected fetch " + url);
	return nextFetch(url, opts);
};
await import(`${pathToFileURL(workerPath).href}?metrics-test=${Date.now()}`);

function responseFor(body, headers = {}) {
	const chunks = [];
	for (let i = 0; i < body.byteLength; i += 17) chunks.push(body.slice(i, Math.min(body.byteLength, i + 17)));
	const stream = new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk);
			controller.close();
		},
	});
	return {
		ok: true,
		status: 200,
		headers: { get: (name) => headers[name.toLowerCase()] ?? null },
		body: stream,
	};
}

async function runWorker({ body, headers, fetchError = null, msgVersion = version }) {
	const result = new Promise((resolve) => { resolveResult = resolve; });
	nextFetch = async () => {
		if (fetchError) throw fetchError;
		return responseFor(body, headers);
	};
	const requestId = Math.floor(Math.random() * 1e9);
	globalThis.self.onmessage({ data: { type: "load-sector", requestId, key, url: "https://same-site.invalid/tiles/sector_0_0.bin.gz", version: msgVersion, timeoutMs: 5000 } });
	const out = await Promise.race([
		result,
		new Promise((_, reject) => setTimeout(() => reject(new Error("worker timeout")), 3000)),
	]);
	resolveResult = null;
	nextFetch = null;
	return out;
}

let assertions = 0;
const ok = (value, message) => { assert.ok(value, message); assertions += 1; };
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); assertions += 1; };

const raw = makeRawBundle();
ok(raw.byteLength > 200, "minimal raw bundle built");

// 1. Static host serves .bin.gz with Content-Encoding: gzip: browser transparently decodes the
//    body to raw bundle bytes while Content-Length remains the compressed wire size.
{
	const compressedLength = 131;
	const msg = await runWorker({ body: raw, headers: { "content-length": String(compressedLength), "content-encoding": "gzip" } });
	eq(msg.ok, true, "transport-decoded bundle decodes");
	eq(msg.wireBytes, compressedLength, "wireBytes uses Content-Length, not decoded body length");
	eq(msg.fetchedBytes, compressedLength, "fetchedBytes mirrors wireBytes");
	eq(msg.bodyBytes, raw.byteLength, "bodyBytes records the post-content-decoding body length");
	eq(msg.rawBytes, raw.byteLength, "rawBytes equals body bytes when the body was already decoded");
	eq(msg.contentEncoding, "gzip", "contentEncoding recorded");
	ok(msg.wireBytes < msg.bodyBytes, "wire bytes are distinguished from decoded body bytes");
}

// 2. Raw gzip served without Content-Encoding: body is compressed; worker gunzips it.
{
	const gz = gzipSync(raw, { level: 9 });
	const msg = await runWorker({ body: new Uint8Array(gz), headers: { "content-length": String(gz.byteLength) } });
	eq(msg.ok, true, "raw gzip bundle decodes");
	eq(msg.wireBytes, gz.byteLength, "wireBytes is the compressed file size");
	eq(msg.bodyBytes, gz.byteLength, "bodyBytes is the compressed body");
	eq(msg.rawBytes, raw.byteLength, "rawBytes is the post-gunzip bundle size");
	eq(msg.contentEncoding, null, "no contentEncoding when served raw");
	ok(msg.rawBytes > msg.bodyBytes && msg.bodyBytes === msg.wireBytes, "body/wire/decode distinction on raw gzip");
}

// 3. Transport-decoded (chunked) response with no Content-Length: wire size is unknown at the
//    worker; main falls back to the manifest's expected tile bytes instead of counting decoded.
{
	const msg = await runWorker({ body: raw, headers: { "content-encoding": "gzip" } });
	eq(msg.ok, true, "chunked transport-decoded bundle decodes");
	eq(msg.wireBytes, null, "unknown wire size is null, never the decoded body length");
	eq(msg.bodyBytes, raw.byteLength, "bodyBytes still recorded");
	eq(msg.rawBytes, raw.byteLength, "rawBytes still recorded");
}

// 4. Decode/parse failure after a response was transferred still reports its transfer/body/raw.
{
	const msg = await runWorker({ body: raw, headers: { "content-length": "140" }, msgVersion: "other-version" });
	eq(msg.ok, false, "version mismatch fails");
	eq(msg.failedPhase, "parse", "failure phase identifies parse");
	eq(msg.wireBytes, 140, "failed attempt still reports wire bytes");
	eq(msg.bodyBytes, raw.byteLength, "failed attempt still reports body bytes");
	eq(msg.rawBytes, raw.byteLength, "failed attempt still reports raw bytes");
	ok(/version mismatch/.test(msg.error), "error message retained");
}

// 5. Fetch failure before any response has no wire/body/raw bytes and reports fetch phase.
{
	const msg = await runWorker({ body: raw, headers: {}, fetchError: new Error("network down") });
	eq(msg.ok, false, "network error fails");
	eq(msg.failedPhase, "fetch", "failure phase identifies fetch");
	eq(msg.wireBytes, null, "no wire bytes before a response");
	eq(msg.bodyBytes, 0, "no body bytes before a response");
	eq(msg.rawBytes, 0, "no raw bytes before a response");
}

console.log(`test-atlas-world-v4-metrics: ${assertions} assertions passed`);

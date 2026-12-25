/*
 * V4 City decode worker: fetch gzipped citywide sector bundles, gunzip, verify magic/schema/version,
 * parse binary mesh/instance arrays, decode embedded ground WebP to raw RGBA off the main thread.
 * Requests can be aborted (not used for loading priority, but present).
 */
const controllers = new Map();
const TYPED = { Float32Array, Uint32Array, Uint16Array, Int16Array, Uint8Array, Int32Array, Uint8ClampedArray };

function ascii(buf, start, len) {
	return new TextDecoder("ascii").decode(new Uint8Array(buf, start, len));
}
function parsePacked(raw, magic, schema, version) {
	const u8 = new Uint8Array(raw);
	if (u8.length < 16) throw new Error("bundle too short");
	const gotMagic = ascii(raw, 0, 8);
	if (gotMagic !== magic) throw new Error(`bad magic ${gotMagic}`);
	const view = new DataView(raw);
	const headerLen = view.getUint32(8, true);
	const bodyLen = view.getUint32(12, true);
	const header = JSON.parse(new TextDecoder("utf8").decode(new Uint8Array(raw, 16, headerLen)));
	if (header.schema !== schema) throw new Error(`schema mismatch ${header.schema}`);
	if (version && header.version !== version) {
		const err = new Error(`version mismatch ${header.version} != ${version}`);
		err.code = "version-mismatch";
		throw err;
	}
	const pad = (4 - (headerLen % 4)) % 4;
	const bodyStart = 16 + headerLen + pad;
	if (raw.byteLength < bodyStart + bodyLen) throw new Error("truncated bundle body");
	return { header, raw, bodyStart };
}
function takeArray(raw, bodyStart, desc, transferList) {
	const Ctor = TYPED[desc.kind];
	if (!Ctor) throw new Error(`unknown buffer kind ${desc.kind}`);
	const bytes = desc.length * (Ctor.BYTES_PER_ELEMENT || 1);
	const ab = raw.slice(bodyStart + desc.offset, bodyStart + desc.offset + bytes);
	transferList.push(ab);
	return new Ctor(ab, 0, desc.length);
}
async function fetchBuffer(url, signal, timeoutMs) {
	// ATLAS-SMOOTH-LOAD: separate first-byte and inter-chunk idle timeouts for slow links.
	// A flat 5 s stall timer aborted legitimate slow-4G streams and restarted multi-MB tiles;
	// headers get firstByteTimeoutMs and the body may pause idleTimeoutMs between chunks.
	const opts = timeoutMs && typeof timeoutMs === "object" ? timeoutMs : { firstByteTimeoutMs: 25000, idleTimeoutMs: 45000 };
	const firstByteTimeoutMs = Math.max(1, Number(opts.firstByteTimeoutMs || 25000));
	const idleTimeoutMs = Math.max(1, Number(opts.idleTimeoutMs || 45000));
	const ctrl = new AbortController();
	let timedOut = false;
	let timeoutPhase = "first-byte";
	let timer = 0;
	const arm = (ms, phase) => {
		clearTimeout(timer);
		timeoutPhase = phase || timeoutPhase;
		timer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (_) {} }, ms);
	};
	const onExternalAbort = () => { try { ctrl.abort(); } catch (_) {} };
	if (signal) {
		if (signal.aborted) { const e = new Error("aborted"); e.name = "AbortError"; throw e; }
		signal.addEventListener("abort", onExternalAbort, { once: true });
	}
	arm(firstByteTimeoutMs, "first-byte");
	try {
		const res = await fetch(url, { signal: ctrl.signal, cache: "default" });
		if (!res.ok) {
			const err = new Error(`HTTP ${res.status} for ${url}`);
			err.status = res.status;
			throw err;
		}
		// Record transfer-size metadata before consuming the body: when a static host serves
		// `.bin.gz` with Content-Encoding: gzip the browser transparently decodes res.body to
		// the full uncompressed bundle, while Content-Length remains the compressed wire size.
		const lenRaw = res.headers && typeof res.headers.get === "function" ? res.headers.get("content-length") : null;
		const contentLength = lenRaw != null && /^\d+$/.test(String(lenRaw).trim()) ? Number(String(lenRaw).trim()) : null;
		const encodingRaw = res.headers && typeof res.headers.get === "function" ? res.headers.get("content-encoding") : null;
		const contentEncoding = encodingRaw ? String(encodingRaw).trim().toLowerCase() : null;
		arm(idleTimeoutMs, "idle");
		let ab;
		if (res.body && typeof res.body.getReader === "function") {
			const reader = res.body.getReader();
			const chunks = [];
			let total = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				chunks.push(value); total += value.byteLength;
				arm(idleTimeoutMs, "idle");
			}
			const out = new Uint8Array(total);
			let off = 0;
			for (const c of chunks) { out.set(c, off); off += c.byteLength; }
			ab = out.buffer;
		} else {
			ab = await res.arrayBuffer();
		}
		return { ab, status: res.status, url, contentLength, contentEncoding };
	} catch (e) {
		if (timedOut) {
			const waitMs = timeoutPhase === "first-byte" ? firstByteTimeoutMs : idleTimeoutMs;
			const err = new Error(`request ${timeoutPhase} timeout after ${waitMs}ms for ${url}`);
			err.code = "timeout";
			err.timeoutPhase = timeoutPhase;
			throw err;
		}
		if (signal && signal.aborted) {
			const err = new Error("aborted");
			err.name = "AbortError";
			throw err;
		}
		throw e;
	} finally {
		clearTimeout(timer);
		if (signal) signal.removeEventListener("abort", onExternalAbort);
	}
}
async function gunzip(ab, signal) {
	if (signal && signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
	const head = new Uint8Array(ab, 0, Math.min(2, ab.byteLength));
	if (!(head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b)) return ab;
	const stream = new Blob([ab]).stream().pipeThrough(new DecompressionStream("gzip"));
	const reader = stream.getReader();
	const chunks = [];
	let total = 0;
	for (;;) {
		if (signal && signal.aborted) {
			try { await reader.cancel(); } catch (_) {}
			throw Object.assign(new Error("aborted"), { name: "AbortError" });
		}
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		total += value.byteLength;
	}
	const out = new Uint8Array(total);
	let off = 0;
	for (const c of chunks) { out.set(c, off); off += c.byteLength; }
	return out.buffer;
}
async function decodeGround(raw, bodyStart, ground, transferList) {
	if (!ground || !ground.bytes) return null;
	const webp = raw.slice(bodyStart + ground.offset, bodyStart + ground.offset + ground.bytes);
	const blob = new Blob([webp], { type: "image/webp" });
	let bmp;
	try {
		bmp = await createImageBitmap(blob);
	} catch (e) {
		throw new Error("ground image decode failed: " + e.message);
	}
	const w = bmp.width, h = bmp.height;
	const canvas = new OffscreenCanvas(w, h);
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	ctx.drawImage(bmp, 0, 0);
	const image = ctx.getImageData(0, 0, w, h);
	bmp.close();
	const out = new Uint8Array(image.data.buffer.slice(0));
	transferList.push(out.buffer);
	return { width: w, height: h, pixels: out, bpp: 4 };
}
function takeMesh(raw, bodyStart, desc, transferList) {
	return {
		position: takeArray(raw, bodyStart, desc.position, transferList),
		normal: takeArray(raw, bodyStart, desc.normal, transferList),
		color: takeArray(raw, bodyStart, desc.color, transferList),
		index: takeArray(raw, bodyStart, desc.index, transferList),
	};
}
async function handleSector(msg) {
	const { requestId, url, version, key, timeoutMs, firstByteTimeoutMs, idleTimeoutMs } = msg;
	const t0 = performance.now();
	let __wireStartEpoch = Date.now(), __wireEndEpoch = __wireStartEpoch, __wireNetMs = 0, __wireRTBytes = 0;
	const controller = new AbortController();
	controllers.set(requestId, controller);
	const transferList = [];
	let phase = "fetch";
	let bodyBytes = 0;
	let rawBytes = 0;
	let wireBytes = null;
	let contentEncoding = null;
	try {
		const fetched = await fetchBuffer(url, controller.signal, {
			firstByteTimeoutMs: firstByteTimeoutMs || (typeof timeoutMs === "number" ? timeoutMs : 25000),
			idleTimeoutMs: idleTimeoutMs || (typeof timeoutMs === "number" ? timeoutMs : 45000),
		});
		__wireEndEpoch = Date.now();
		try {
			const __rl = (typeof performance !== "undefined" && performance.getEntriesByName) ? performance.getEntriesByName(url) : [];
			const __re = __rl && __rl.length ? __rl[__rl.length - 1] : null;
			if (__re && __re.responseEnd > 0) {
				const __orig = (typeof performance !== "undefined" && performance.timeOrigin) ? performance.timeOrigin : 0;
				if (__orig) { __wireStartEpoch = Math.round((__orig + __re.startTime) * 1000) / 1000; __wireEndEpoch = Math.round((__orig + __re.responseEnd) * 1000) / 1000; }
				__wireNetMs = Math.max(0, Number(__re.responseEnd) - Number(__re.startTime));
				__wireRTBytes = Number(__re.transferSize) || Number(__re.encodedBodySize) || 0;
			}
		} catch (_) {}
		const tFetch = performance.now();
		bodyBytes = fetched.ab.byteLength;
		contentEncoding = fetched.contentEncoding;
		if (fetched.contentLength != null) wireBytes = fetched.contentLength;
		else if (!contentEncoding || contentEncoding === "identity") wireBytes = bodyBytes;
		// else: browser decoded a content-encoded body and no Content-Length was exposed; the
		// caller falls back to the manifest's expected tile bytes instead of counting decoded bytes.
		phase = "gunzip";
		const raw = await gunzip(fetched.ab, controller.signal);
		const tGunzip = performance.now();
		rawBytes = raw.byteLength;
		phase = "parse";
		const { header, bodyStart } = parsePacked(raw, "ATLASCT1", "atlas-v4-city-bundle/1", version);
		const [hx, hz] = key.split("_").map(Number);
		if (header.sector[0] !== hx || header.sector[1] !== hz) throw new Error("sector key mismatch");
		const meshes = {
			buildings: takeMesh(raw, bodyStart, header.meshes.buildings, transferList),
			roads: takeMesh(raw, bodyStart, header.meshes.roads, transferList),
		};
		const treeGroups = (header.treeGroups || []).map((g) => ({
			prototype: g.prototype,
			matrices: takeArray(raw, bodyStart, g.matrices, transferList),
			colors: takeArray(raw, bodyStart, g.colors, transferList),
		}));
		const forest = header.forest && header.forest.count ? takeArray(raw, bodyStart, header.forest, transferList) : new Uint8Array(0);
		let denseTrees = null;
		if (header.denseTrees && header.denseTrees.count) {
			const dt = header.denseTrees;
			denseTrees = {
				x: takeArray(raw, bodyStart, dt.x, transferList), z: takeArray(raw, bodyStart, dt.z, transferList),
				h: takeArray(raw, bodyStart, dt.h, transferList), d: takeArray(raw, bodyStart, dt.d, transferList),
				seed: takeArray(raw, bodyStart, dt.seed, transferList), flags: takeArray(raw, bodyStart, dt.flags, transferList),
				count: dt.count,
			};
		}
		phase = "decode";
		const ground = await decodeGround(raw, bodyStart, header.ground, transferList);
		const tEnd = performance.now();
		self.postMessage({
			type: "sector-result", requestId, ok: true, key, version, header, meshes, treeGroups, forest, denseTrees, ground,
			fetchedBytes: wireBytes, wireBytes, bodyBytes, rawBytes, contentEncoding,
			timing: {
				fetchMs: +(tFetch - t0).toFixed(2), gunzipMs: +(tGunzip - tFetch).toFixed(2),
				parseDecodeMs: +(tEnd - tGunzip).toFixed(2), totalWorkerMs: +(tEnd - t0).toFixed(2),
				fetchStartEpoch: __wireStartEpoch, fetchEndEpoch: __wireEndEpoch, fetchNetMs: +__wireNetMs.toFixed(2), wireRTBytes: __wireRTBytes,
			},
		}, transferList);
	} catch (e) {
		const aborted = e && (e.name === "AbortError" || (controller.signal && controller.signal.aborted));
		self.postMessage({
			type: "sector-result", requestId, ok: false, key, aborted, error: String((e && e.message) || e),
			code: (e && e.code) || null, status: (e && e.status) || null, timeoutPhase: (e && e.timeoutPhase) || null,
			failedPhase: phase, wireBytes, bodyBytes, rawBytes, contentEncoding,
			timing: { totalWorkerMs: +(performance.now() - t0).toFixed(2) },
		});
	} finally {
		controllers.delete(requestId);
	}
}
self.onmessage = (event) => {
	const msg = event.data || {};
	if (msg.type === "abort") {
		const c = controllers.get(msg.requestId);
		if (c) { try { c.abort(); } catch (_) {} }
		return;
	}
	if (msg.type === "load-sector") { handleSector(msg); return; }
};

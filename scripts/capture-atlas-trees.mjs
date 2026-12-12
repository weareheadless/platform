#!/usr/bin/env node
/**
 * Phase 1b/1c: the real canopy trees, measured at the four acceptance poses.
 *
 *   xvfb-run -a node scripts/capture-atlas-trees.mjs [baseUrl] [date]
 *
 * For each pose × 12:30/23:00 it captures the same camera twice — with the tree layer and with
 * `?trees=0` — and measures the one-repaint delta of GL draws and triangles, the bytes the pair
 * requested, and the renders at rest after settle. It also captures the owner's area page with
 * the UI on, the crown/top debug masks used to prove a sunlit crown top is lighter than the
 * ground under it, and the 404 fail-soft pair (a routed 404 on the tree pair vs `?trees=0`),
 * which must be pixel-identical.
 *
 * All numbers are measured on this box with the software renderer; they are deltas against the
 * same build with the layer switched off, never totals.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4351").replace(/\/$/, "");
const date = (process.argv[3] ?? "2026-12-12").replace(/\//g, "-");
const out = "/home/admin/hp-atlas-living-ship/docs/evidence/atlas-trees";
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
const TIMES = ["12:30", "23:00"];
const POSES = ["home", "area", "z16.3", "z17.5"];
const CENTER = [-87.4619, 20.1986];
mkdirSync(`${out}/measure`, { recursive: true });

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const raw = (path) => execFileSync("convert", [path, "-depth", "8", "rgb:-"], { maxBuffer: 192 * 1024 * 1024 });
const dims = (path) => {
	const [w, h] = execFileSync("identify", ["-format", "%w %h", path]).toString().trim().split(" ").map(Number);
	return { w, h };
};
const linear = (v) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lab = (r, g, b) => {
	const R = linear(r), G = linear(g), B = linear(b);
	let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
	let y = R * 0.2126 + G * 0.7152 + B * 0.0722;
	let z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
	const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
	x = f(x); y = f(y); z = f(z);
	const L = 116 * y - 16;
	const a = 500 * (x - y);
	const bb = 200 * (y - z);
	return { L, a, b: bb, C: Math.hypot(a, bb), H: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360 };
};
const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)))];
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const hueMean = (rows) => {
	let sx = 0, sy = 0, n = 0;
	for (const row of rows) {
		if (row.C < 4) continue;
		const rad = (row.H * Math.PI) / 180;
		sx += Math.cos(rad); sy += Math.sin(rad); n += 1;
	}
	if (!n) return null;
	const h = (Math.atan2(sy, sx) * 180) / Math.PI;
	return h < 0 ? h + 360 : h;
};
const summarize = (rows) => {
	if (!rows.length) return null;
	const L = rows.map((row) => row.L).sort((a, b) => a - b);
	const C = rows.map((row) => row.C);
	const H = hueMean(rows);
	return {
		n: rows.length,
		Lmean: +mean(L).toFixed(2),
		Lp50: +pct(L, 0.5).toFixed(2),
		Lp5: +pct(L, 0.05).toFixed(2),
		Lp95: +pct(L, 0.95).toFixed(2),
		Cmean: +mean(C).toFixed(2),
		Hmean: H === null ? null : +H.toFixed(1),
	};
};

const metrics = { base, date, pose: { zoom163: 16.3, zoom175: 17.5, center: CENTER }, frames: [], masks: [], bytes: [], idle: [], errors: [] };

const instrument = (context) =>
	context.addInitScript(() => {
		globalThis.__gl = { draws: 0, tris: 0 };
		const count = (mode, n) => {
			if (mode === 4) globalThis.__gl.tris += n / 3;
			else if (mode === 5 || mode === 6) globalThis.__gl.tris += Math.max(0, n - 2);
		};
		for (const proto of [globalThis.WebGL2RenderingContext?.prototype, globalThis.WebGLRenderingContext?.prototype]) {
			if (!proto) continue;
			for (const call of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
				const original = proto[call];
				if (typeof original !== "function") continue;
				proto[call] = function patched(...args) {
					globalThis.__gl.draws += 1;
					const instanced = call.endsWith("Instanced");
					if (call.startsWith("drawElements")) count(args[0], args[1] * (instanced ? args[4] : 1));
					else count(args[0], args[2] * (instanced ? args[3] : 1));
					return original.apply(this, args);
				};
			}
		}
	});

const newPage = async (context) => {
	const page = await context.newPage();
	page.setDefaultTimeout(180000);
	page.on("pageerror", (error) => metrics.errors.push(String(error).slice(0, 240)));
	page.on("console", (message) => { if (message.type() === "error") metrics.errors.push(`console ${message.text().slice(0, 200)}`); });
	return page;
};

const urlFor = (pose, time, trees, dateParam = date) => {
	const place = pose === "home" ? "city=tulum" : "city=tulum&hood=aldea%20zama";
	const suffix = trees ? "" : "&trees=0";
	return `${base}/explore?${place}&t=${time}&date=${dateParam}${suffix}`;
};

const hideUi = (page) =>
	page.evaluate((css) => {
		const style = document.createElement("style");
		style.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(style);
	}, HIDE);

const settle = async (page, { waitTrees = true } = {}) => {
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 180000 });
	// The arrival flight and the clock's first paint are separate moments from `usefulAt`; the
	// custom layers are not re-added after a map swap or a lost context, so wait for the settled
	// marker before touching the camera.
	await page.waitForFunction(() => {
		const names = performance.getEntriesByType("mark").map((entry) => entry.name);
		return names.includes("atlas:city-settled") || names.includes("atlas:handover");
	}, null, { timeout: 180000 }).catch(() => {});
	for (let attempt = 0; attempt < 2; attempt++) {
		await page.waitForFunction(() => {
			const api = window.__atlasMap;
			return api && api.descending !== true && !api.travelling?.() && !api.raw.isMoving();
		}, null, { timeout: 120000 }).catch(() => {});
		await page.evaluate(() => { window.__probeMap = window.__atlasMap.raw; });
		await page.waitForTimeout(1800);
		const same = await page.evaluate(() => window.__atlasMap.raw === window.__probeMap);
		if (same) break;
	}
	await page.waitForTimeout(1000);
	if (waitTrees) {
		await page.waitForFunction(() => {
			const stats = window.__atlasMap?.trees?.stats?.();
			if (!stats) return true;
			return stats.pending === undefined || stats.pending === 0;
		}, null, { timeout: 120000 }).catch(() => {});
		await page.waitForTimeout(1200);
	}
};

/** Load and wait for a stable, healthy map; one reload if the renderer lost its context or a
 *  map swap removed the custom layers (MapLibre cannot restore a custom layer after loss). */
const load = async (page, url, { waitTrees = true } = {}) => {
	for (let attempt = 0; attempt < 2; attempt++) {
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await settle(page, { waitTrees });
		const healthy = await page.evaluate((trees) => {
			const api = window.__atlasMap;
			const map = api?.raw;
			if (!api || !map) return false;
			try {
				if (map.getCanvas().getContext("webgl2")?.isContextLost?.()) return false;
			} catch {
				return false;
			}
			return trees ? Boolean(map.getLayer("atlas-trees")) : true;
		}, waitTrees);
		if (healthy) return true;
		console.log("map unhealthy after load; retrying once", url);
	}
	return false;
};

const pose = async (page, name) => {
	if (name === "z16.3" || name === "z17.5") {
		await page.evaluate(({ name, center }) => {
			const map = window.__atlasMap.raw;
			map.setMaxZoom(18);
			map.jumpTo({ center, zoom: name === "z16.3" ? 16.3 : 17.5, pitch: 70, bearing: 100.68 });
		}, { name, center: CENTER });
		await settle(page);
	} else {
		await page.waitForTimeout(600);
	}
};

const treeBytes = (page) =>
	page.evaluate(() =>
		performance
			.getEntriesByType("resource")
			.filter((entry) => entry.name.includes("/2b8e9b70bd0a/trees."))
			.reduce(
				(acc, entry) => {
					const key = entry.name.endsWith(".json") ? "index" : "bin";
					acc[key].transfer += entry.transferSize || 0;
					acc[key].encoded += entry.encodedBodySize || 0;
					acc[key].requests += 1;
					return acc;
				},
				{ bin: { transfer: 0, encoded: 0, requests: 0 }, index: { transfer: 0, encoded: 0, requests: 0 } },
			),
	);

const repaintCost = async (page) => {
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 }).catch(() => {});
	await page.waitForTimeout(800);
	const before = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasMap.renders() }));
	await page.evaluate(() => window.__atlasMap.raw.triggerRepaint());
	await page.waitForTimeout(900);
	const after = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasMap.renders() }));
	return {
		draws: after.draws - before.draws,
		triangles: Math.round(after.tris - before.tris),
		renders: after.renders - before.renders,
	};
};

const idleRenders = async (page) => {
	await page.waitForTimeout(1400);
	const before = await page.evaluate(() => window.__atlasMap.renders());
	await page.waitForTimeout(2000);
	const after = await page.evaluate(() => window.__atlasMap.renders());
	return after - before;
};

const shot = async (page, name, poseName) => {
	const path = `${out}/${name}.jpg`;
	if (poseName === "area") await page.screenshot({ path, type: "jpeg", quality: 92, timeout: 120000 });
	else await page.locator(".ca-map").first().screenshot({ path, type: "jpeg", quality: 93, timeout: 120000 });
	return path;
};

const captureFrame = async (page, poseName, time, trees) => {
	await settle(page);
	await pose(page, poseName);
	await settle(page);
	if (poseName === "home") await page.waitForTimeout(200);
	const stats = await page.evaluate(() => (window.__atlasMap?.trees ? window.__atlasMap.trees.stats() : null));
	const bytes = await treeBytes(page);
	const cost = await repaintCost(page);
	const idle = await idleRenders(page);
	const file = await shot(page, `${poseName}-${time.replace(":", "-")}-${trees ? "on" : "off"}`, poseName);
	const row = {
		pose: poseName,
		time,
		trees: Boolean(trees),
		file: file.split("/").pop(),
		stats,
		bytes,
		cost,
		idle,
		camera: await page.evaluate(() => {
			const map = window.__atlasMap.raw;
			return { zoom: +map.getZoom().toFixed(3), pitch: +map.getPitch().toFixed(2), bearing: +map.getBearing().toFixed(2) };
		}),
	};
	metrics.frames.push(row);
	writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
	console.log(JSON.stringify({ pose: poseName, time, trees: Boolean(trees), draws: cost.draws, triangles: cost.triangles, instances: stats?.instances ?? 0, idle }));
	return row;
};

/* ---- the four poses × two hours × on/off ------------------------------------------------ */
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await instrument(context);
const page = await newPage(context);

for (const time of TIMES) {
	for (const poseName of POSES) {
		for (const trees of [true, false]) {
			await load(page, urlFor(poseName, time, trees), { waitTrees: trees });
			await captureFrame(page, poseName, time, trees);
		}
	}
}

/* ---- the debug masks and the crown-vs-ground proof, at z16.3 ----------------------------- */
for (const time of TIMES) {
	await load(page, urlFor("z16.3", time, true), { waitTrees: true });
	await settle(page);
	await pose(page, "z16.3");
	await settle(page);
	await hideUi(page);
	await page.waitForTimeout(400);
	const real = `${out}/measure/z16.3-${time.replace(":", "-")}-real.png`;
	await page.locator(".ca-map").first().screenshot({ path: real, type: "png", timeout: 120000 });
	const crop = await page.evaluate(() => {
		const rect = window.__atlasMap.raw.getCanvas().getBoundingClientRect();
		return { w: Math.round(rect.width), h: Math.round(rect.height) };
	});
	const ground = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const rect = map.getCanvas().getBoundingClientRect();
		const points = [];
		for (let y = 6; y < rect.height; y += 12) {
			for (let x = 6; x < rect.width; x += 12) {
				const features = map.queryRenderedFeatures([x, y]);
				const top = features[0]?.layer?.id ?? "";
				if (top === "earth" || top.startsWith("vegetation") || top === "canopy-grain") points.push([x, y]);
			}
		}
		return { points, rect: { w: Math.round(rect.width), h: Math.round(rect.height) } };
	});
	const masks = {};
	for (const [mode, name] of [[1, "crown"], [2, "top"]]) {
		await page.evaluate((mode) => window.__atlasMap.trees.setDebug(mode), mode);
		await page.waitForTimeout(700);
		const path = `${out}/measure/z16.3-${time.replace(":", "-")}-${name}-mask.png`;
		await page.locator(".ca-map").first().screenshot({ path, type: "png", timeout: 120000 });
		masks[name] = path;
	}
	await page.evaluate(() => window.__atlasMap.trees.setDebug(0));
	await page.waitForTimeout(400);
	const realPixels = raw(real);
	const maskPixels = { crown: raw(masks.crown), top: raw(masks.top) };
	const { w, h } = dims(real);
	const magenta = (buffer, index) => buffer[index] > 200 && buffer[index + 1] < 60 && buffer[index + 2] > 200;
	const rows = (buffer) => {
		const out = [];
		for (let i = 0; i < buffer.length; i += 3) {
			if (!magenta(buffer, i)) continue;
			const pixel = i;
			out.push(lab(realPixels[pixel], realPixels[pixel + 1], realPixels[pixel + 2]));
		}
		return out;
	};
	const crownMask = maskPixels.crown;
	const inCrown = (x, y) => {
		const i = (y * w + x) * 3;
		return magenta(crownMask, i);
	};
	const groundRows = ground.points.filter(([x, y]) => !inCrown(x, y)).map(([x, y]) => {
		const i = (y * w + x) * 3;
		return lab(realPixels[i], realPixels[i + 1], realPixels[i + 2]);
	});
	const measurement = {
		time,
		pose: "z16.3",
		crop,
		canvas: { w, h },
		crown: summarize(rows(maskPixels.crown)),
		crownTop: summarize(rows(maskPixels.top)),
		ground: summarize(groundRows),
		groundPoints: ground.points.length,
	};
	metrics.masks.push(measurement);
	writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
	console.log("mask", time, JSON.stringify({ crown: measurement.crown, top: measurement.crownTop, ground: measurement.ground }));
}

/* ---- fail-soft: a routed 404 on the pair must equal `?trees=0` --------------------------- */
{
	const routeContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
	await instrument(routeContext);
	await routeContext.route("**/atlas-map/2b8e9b70bd0a/**", (route) => route.fulfill({ status: 404, body: "not found" }));
	const failPage = await newPage(routeContext);
	await load(failPage, urlFor("z16.3", "12:30", true), { waitTrees: false });
	await settle(failPage);
	await pose(failPage, "z16.3");
	await settle(failPage);
	await hideUi(failPage);
	await failPage.waitForTimeout(1600);
	const failPath = `${out}/measure/failsoft-404.png`;
	await failPage.locator(".ca-map").first().screenshot({ path: failPath, type: "png", timeout: 120000 });
	await failPage.close();
	await routeContext.close();

	const offContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
	await instrument(offContext);
	const offPage = await newPage(offContext);
	await load(offPage, urlFor("z16.3", "12:30", false), { waitTrees: false });
	await settle(offPage);
	await pose(offPage, "z16.3");
	await settle(offPage);
	await hideUi(offPage);
	await offPage.waitForTimeout(1600);
	const offPath = `${out}/measure/failsoft-off.png`;
	await offPage.locator(".ca-map").first().screenshot({ path: offPath, type: "png", timeout: 120000 });
	await offPage.close();
	await offContext.close();

	let diff = null;
	try {
		const result = execFileSync("compare", ["-metric", "AE", failPath, offPath, "null:"], { stdio: ["ignore", "pipe", "pipe"] });
		diff = { differentPixels: Number(String(result).trim() || 0) };
	} catch (error) {
		// ImageMagick's compare exits 1 when the images differ and prints the count on stderr.
		const text = String(error.stderr ?? "").trim();
		diff = { differentPixels: Number((/(\d+)/.exec(text) ?? [])[1] ?? -1), raw: text.slice(0, 120) };
	}
	metrics.failsoft = { failPath: failPath.split("/").pop(), offPath: offPath.split("/").pop(), ...diff };
	writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
	console.log("failsoft", JSON.stringify(metrics.failsoft));
}

await browser.close();
metrics.errors = [...new Set(metrics.errors)].slice(0, 20);
writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
console.log(JSON.stringify({ frames: metrics.frames.length, masks: metrics.masks.length, errors: metrics.errors }, null, 1));

#!/usr/bin/env node
/**
 * The enhancement levers, measured in the real app on the dev server.
 *
 *   xvfb-run -a node measure.mjs [base] [outDir]
 *
 * This host has no GPU (`/dev/dri/card0` is bochs, no renderer): Chromium rasterises with
 * SwiftShader, so every millisecond below is a software-raster floor and not a phone. The
 * deltas between levers are the honest part; the absolute numbers are pessimistic by design,
 * and supersampling is the lever that a CPU rasteriser punishes hardest.
 *
 * Sections:
 *   A  cost: for every pose and every state (none / ss / bloom / grain / all) — draw calls,
 *      triangles, device pixels (the fill-rate cost, which is exact and load-independent) and
 *      paint time per frame around MapLibre's own painter with gl.finish, so the browser's rAF
 *      wait is excluded. On a contended host the median is contention and the minimum is the
 *      frame; both are reported, and D says what the host was doing.
 *   B  idle: __atlasRenders over 4 s at rest, per state. The map must stay at 0.
 *   C  cold: three cold opening shots per state, intent -> handover, p75.
 *   D  stills: one camera, five states, z15 / z16.3 / z17.5, desktop and phone (phone clipped
 *      in height: a full-viewport headless phone shot drops the WebGL canvas).
 *   E  crops: 1:1 pairs per lever, so crispness and glow are judged without page scaling.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const base = (process.argv[2] ?? "http://127.0.0.1:4347").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/atlas-live-check/enhance";
mkdirSync(`${out}/stills`, { recursive: true });
mkdirSync(`${out}/crops`, { recursive: true });

const TULUM = [-87.4636, 20.2116];
const PLAYA = [-87.0733, 20.6296];
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.cw__stage-top,.cw__stage-tools,.ca-map__hud,.ca-inst{visibility:hidden!important}";
const STATES = [
	["none", { ss: false, bloom: false, grain: false }],
	["ss", { ss: true, bloom: false, grain: false }],
	["bloom", { ss: false, bloom: true, grain: false }],
	["grain", { ss: false, bloom: false, grain: true }],
	["all", { ss: true, bloom: true, grain: true }],
];

const report = { base, when: new Date().toISOString(), gl: "swiftshader (no GPU on this host)", cost: [], idle: [], cold: [], stills: [], crops: [], notes: [] };
const log = (...a) => console.log(...a);

const launch = () =>
	chromium.launch({
		headless: false,
				args: [
			"--no-sandbox",
			"--use-gl=swiftshader",
			"--enable-unsafe-swiftshader",
			"--disable-dev-shm-usage",
			"--disable-background-timer-throttling",
			"--disable-renderer-backgrounding",
			"--disable-backgrounding-occluded-windows",
			"--disable-features=CalculateNativeWinOcclusion",
		],
	});

/** Count real GL work per painted frame, and time MapLibre's own paint. */
const instrument = () => {
	window.__gl = { calls: 0, tris: 0 };
	const bump = (mode, count) => {
		window.__gl.calls++;
		if (mode === 4 || mode === 5 || mode === 6) window.__gl.tris += count / 3;
	};
	for (const proto of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
		if (!proto) continue;
		for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
			const original = proto.prototype[name];
			if (!original) continue;
			proto.prototype[name] = function (...rest) {
				if (name.startsWith("drawArrays")) bump(rest[0], rest[2] ?? 0);
				else bump(rest[0], rest[1] ?? 0);
				return original.apply(this, rest);
			};
		}
	}
	// MapLibre's painter is where a frame is actually drawn; timing here excludes the browser's
	// own rAF wait, so the number is the frame's cost and not the scheduler's.
	window.__paint = { ms: [], calls: 0, tris: 0 };
	const hook = (map) => {
		if (!map.painter || map.painter.__hooked) return false;
		map.painter.__hooked = true;
		const gl = map.painter.context?.gl;
		const original = map.painter.render.bind(map.painter);
		map.painter.render = (style, options) => {
			window.__gl.calls = 0;
			window.__gl.tris = 0;
			const t0 = performance.now();
			const result = original(style, options);
			// This host rasterises on the CPU, so a paint's GL calls are queued, not done. finish()
			// is what turns the measurement into the frame's real cost.
			if (gl) gl.finish();
			window.__paint.ms.push(performance.now() - t0);
			window.__paint.calls = window.__gl.calls;
			window.__paint.tris = window.__gl.tris;
			return result;
		};
		return true;
	};
	window.__hookPainter = hook;
};

/**
 * Glyph ranges are the only data this map loads late: symbols appear as their PBF ranges land,
 * and on a contended box that can be a minute after the tiles are done. A comparison between
 * two states is only valid while that is finished, so the gate is "no glyph/sprite request in
 * flight for 6 s, no repaint for 3 s, and two screenshots that are byte-identical".
 */
const collectNetwork = (page) => {
	const inflight = new Set();
	const seen = { glyphs: 0, sprites: 0, images: 0 };
	page.on("request", (request) => {
		const url = request.url();
		if (!/\/(glyphs|sprites?)\//.test(url) && !/\.pbf/.test(url)) return;
		inflight.add(request);
	});
	const done = (request) => inflight.delete(request);
	page.on("requestfinished", done);
	page.on("requestfailed", done);
	page.on("response", (response) => {
		const url = response.url();
		if (/\/glyphs\//.test(url)) seen.glyphs++;
		else if (/\/sprites?\//.test(url)) seen.sprites++;
	});
	return { inflight, seen };
};

const waitGlyphs = async (page, net, quietMs = 6000, timeoutMs = 180000) => {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		await page.waitForTimeout(quietMs);
		if (net.inflight.size === 0) return true;
	}
	return false;
};

const waitLive = (page, timeout = 240000) =>
	page.waitForFunction(
		() => {
			const a = window.__atlasMap;
			return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving();
		},
		null,
		{ timeout },
	);

const settle = async (page, extra = 2200) => {
	await page.waitForFunction(() => window.__atlasMap.raw.areTilesLoaded(), null, { timeout: 120000 }).catch(() => {});
	await page.evaluate(
		() =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				let done = false;
				const finish = () => {
					if (done) return;
					done = true;
					requestAnimationFrame(() => requestAnimationFrame(resolve));
				};
				if (!map.isMoving() && map.areTilesLoaded()) finish();
				else map.once("idle", finish);
				setTimeout(finish, 20000);
			}),
	);
	await page.waitForTimeout(extra);
};

const setState = async (page, state) => {
	await page.evaluate((s) => window.__atlasEnhance.set(s), state);
	// The ratio change resizes the canvas; two frames later the style has repainted.
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
	await page.waitForTimeout(450);
};

/** Paint time and GL work for `runs` forced frames at the current state. */
const cost = (page, runs = 7) =>
	page.evaluate(
		(runs) =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				window.__paint.ms = [];
				let done = 0;
				const next = () => {
					if (done++ >= runs) {
						const ms = window.__paint.ms.slice().sort((a, b) => a - b);
						const canvas = map.getCanvas();
						resolve({
							// This host rasterises on the CPU and is shared with other capture jobs, so a
							// median is contention and a minimum is the frame. Both are reported.
							paintMsMin: +ms[0].toFixed(1),
							paintMsMedian: +ms[Math.floor(ms.length / 2)].toFixed(1),
							paintMsP90: +ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.9))].toFixed(1),
							samples: window.__paint.ms.map((v) => +v.toFixed(1)),
							calls: window.__paint.calls,
							tris: Math.round(window.__paint.tris),
							canvas: {
								width: canvas.width,
								height: canvas.height,
								ratio: map.getPixelRatio(),
								fragments: canvas.width * canvas.height,
							},
							// The bloom's own texture work, if it is on this frame.
							bloom: window.__atlasBloomStats ? { ...window.__atlasBloomStats } : null,
						});
						return;
					}
					map.once("render", next);
					map.triggerRepaint();
				};
				window.__paint.ms = [];
				next();
			}),
		runs,
	);

const pose = async (page, center, zoom, pitch) => {
	await page.evaluate(({ center, zoom, pitch }) => window.__atlasMap.raw.jumpTo({ center, zoom, pitch, bearing: 0 }), { center, zoom, pitch });
	await settle(page);
};

// ------------------------------------------------------------------------------- browser
const browser = await launch();

// ------------------------------------------------------------------- A + B: cost and idle
for (const [label, viewport, dpr, phone] of [
	["desktop", { width: 1440, height: 900 }, 1, false],
	["phone", { width: 390, height: 844 }, 2, true],
]) {
	const context = await browser.newContext({ viewport, deviceScaleFactor: dpr, isMobile: false });
	await context.addInitScript(instrument);
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(`${base}/explore?city=tulum&enhance=none`, { waitUntil: "domcontentloaded", timeout: 240000 });
	await waitLive(page);
	await page.evaluate(() => window.__hookPainter(window.__atlasMap.raw));
	await page.addStyleTag({ content: HIDE });
	await settle(page, 3000);
	const net = collectNetwork(page);
	await waitGlyphs(page, net);
	report.notes.push(`${label}: ${JSON.stringify(await page.evaluate(() => window.__atlasEnhance.get()))}`);

	for (const [poseName, center, zoom, pitch] of [
		["z15", TULUM, 15, 52],
		["z16.3", TULUM, 16.3, 60],
	]) {
		await pose(page, center, zoom, pitch);
		for (const [stateName, state] of STATES) {
			await setState(page, state);
			const c = await cost(page);
			const row = { viewport: label, pose: poseName, state: stateName, ...c };
			report.cost.push(row);
			log(`cost ${label} ${poseName} ${stateName}: paint min ${c.paintMsMin} / med ${c.paintMsMedian} ms calls ${c.calls} tris ${c.tris} canvas ${c.canvas.width}x${c.canvas.height}@${c.canvas.ratio}x = ${(c.canvas.fragments / 1e6).toFixed(2)} Mpx`);
		}
		// Idle at rest, per state: the map must render nothing.
		for (const [stateName, state] of STATES) {
			await setState(page, state);
			const before = await page.evaluate(() => window.__atlasRenders ?? 0);
			await page.waitForTimeout(4000);
			const after = await page.evaluate(() => window.__atlasRenders ?? 0);
			report.idle.push({ viewport: label, pose: poseName, state: stateName, renders4s: after - before });
			log(`idle ${label} ${poseName} ${stateName}: ${after - before} renders / 4 s`);
		}
	}
	report.notes.push(`${label} page errors: ${JSON.stringify(errors.slice(0, 6))}`);
	await context.close();
}

// ----------------------------------------------------------------------------- C: cold shot
const coldShot = async (label, state) => {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
	await context.addInitScript(instrument);
	const page = await context.newPage();
	const query = `enhance=${state}`;
	await page.goto(`${base}/explore?${query}`, { waitUntil: "domcontentloaded", timeout: 240000 });
	await page.waitForSelector("[data-entry-city]", { timeout: 120000 });
	await page.locator("[data-entry-city][data-city-name='Tulum']").first().click();
	await page
		.waitForFunction(() => performance.getEntriesByType("mark").some((e) => e.name === "atlas:city-settled"), null, { timeout: 240000 })
		.catch(() => {});
	await waitLive(page);
	await settle(page, 1200);
	const marks = await page.evaluate(() => {
		const first = {};
		for (const e of performance.getEntriesByType("mark")) if (first[e.name] === undefined) first[e.name] = Math.round(e.startTime);
		return first;
	});
	const handover = marks["atlas:handover"] - marks["atlas:city-intent"];
	const settled = marks["atlas:city-settled"] - marks["atlas:city-intent"];
	const pick = await page.evaluate(() => window.__atlasEnhance.get());
	await context.close();
	return { label, state, handover, intentToSettled: settled, pick, marks };
};
for (const state of ["none", "all"]) {
	for (let run = 1; run <= 3; run += 1) {
		const row = await coldShot(`${state} run ${run}`, state);
		report.cold.push(row);
		log(`cold ${state} #${run}: handover ${row.handover} ms, settled ${row.intentToSettled} ms`);
	}
}
const p75 = (values) => {
	const v = values.slice().sort((a, b) => a - b);
	return v.length === 1 ? v[0] : v[Math.min(v.length - 1, Math.floor(v.length * 0.75))];
};
for (const state of ["none", "all"]) {
	const rows = report.cold.filter((r) => r.state === state);
	report.notes.push(`cold ${state}: handover p75 = ${p75(rows.map((r) => r.handover))} ms over ${rows.length} runs`);
}

// --------------------------------------------------------------- D + E: stills and crops
const stills = async (label, viewport, dpr, clip) => {
	const context = await browser.newContext({ viewport, deviceScaleFactor: dpr, isMobile: false });
	await context.addInitScript(instrument);
	const page = await context.newPage();
	const net = collectNetwork(page);
	await page.goto(`${base}/explore?city=tulum&enhance=none`, { waitUntil: "domcontentloaded", timeout: 240000 });
	await waitLive(page);
	await page.addStyleTag({ content: HIDE });
	await settle(page, 3000);
	await waitGlyphs(page, net, 8000);
	for (const [zoomName, zoom, pitch] of [
		["z15", 15, 52],
		["z16.3", 16.3, 60],
		["z17.5", 17.5, 55],
	]) {
		await pose(page, TULUM, zoom, pitch);
		await waitGlyphs(page, net, 8000);
		for (const [stateName, state] of STATES) {
			await setState(page, state);
			const file = `${out}/stills/${label}-${zoomName}-${stateName}.png`;
			await page.screenshot({ path: file, clip: clip ?? undefined });
			const settings = await page.evaluate(() => window.__atlasEnhance.get());
			report.stills.push({ viewport: label, pose: zoomName, state: stateName, file, settings });
		}
		// Determinism check: the baseline again at the end of the run. If this differs from the
		// first shot, a difference between states is the harness and not the lever.
		await setState(page, { ss: false, bloom: false, grain: false });
		const again = await page.screenshot({ clip: clip ?? undefined });
		await sharp(again).toFile(`${out}/stills/${label}-${zoomName}-none-again.png`);
		// Compare pixels, not PNG encoding: a difference here means the harness moved between two
		// states and not the lever, so the pose's pairs are void.
		const raw = async (file) => (await sharp(file).raw().toBuffer({ resolveWithObject: true })).data;
		const a = await raw(`${out}/stills/${label}-${zoomName}-none.png`);
		const b = await raw(`${out}/stills/${label}-${zoomName}-none-again.png`);
		const same = a.length === b.length && Buffer.compare(a, b) === 0;
		report.notes.push(`${label} ${zoomName}: baseline reproduces after the run: ${same}`);
	}
	await context.close();
};

await stills("desktop", { width: 1440, height: 900 }, 1, null);
report.notes.push("phone stills are clipped to 390x700: a full-viewport headless phone shot drops the WebGL canvas");
await stills("phone", { width: 390, height: 844 }, 2, { x: 0, y: 0, width: 390, height: 700 });

// 1:1 crop pairs. Two regions of the desktop z16.3 frame: dense roofs with a street name, and
// the pitch/park edge where a tile boundary and a road casing meet the ground.
const CROPS = [
	["roofs", { left: 700, top: 560, width: 520, height: 320 }],
	["edge", { left: 120, top: 360, width: 520, height: 320 }],
];
const pair = async (region, leftLabel, leftFile, rightLabel, rightFile, name) => {
	const l = await sharp(leftFile).extract(region).toBuffer();
	const r = await sharp(rightFile).extract(region).toBuffer();
	const { width, height } = region;
	const gap = 8;
	const head = 34;
	const svg = Buffer.from(
		`<svg width="${width * 2 + gap}" height="${head}" xmlns="http://www.w3.org/2000/svg">
			<rect width="100%" height="100%" fill="#f4f1ea"/>
			<text x="6" y="14" font-family="DejaVu Sans Mono" font-size="11" fill="#1c1c1a">left: ${leftLabel}</text>
			<text x="${width + gap + 6}" y="14" font-family="DejaVu Sans Mono" font-size="11" fill="#1c1c1a">right: ${rightLabel}</text>
			<text x="6" y="28" font-family="DejaVu Sans Mono" font-size="9" fill="#6b6b64">1:1 crop of ${name} at ${width}x${height}, no scaling of the page</text>
		</svg>`,
	);
	await sharp({ create: { width: width * 2 + gap, height: head + height, channels: 3, background: "#f4f1ea" } })
		.composite([
			{ input: svg, left: 0, top: 0 },
			{ input: l, left: 0, top: head },
			{ input: r, left: width + gap, top: head },
		])
		.png()
		.toFile(`${out}/crops/${name}.png`);
	log(`crop ${out}/crops/${name}.png`);
};

for (const [regionName, region] of CROPS) {
	for (const lever of ["ss", "bloom", "grain"]) {
		const name = `${regionName}-${lever}`;
		await pair(region, "none", `${out}/stills/desktop-z16.3-none.png`, lever, `${out}/stills/desktop-z16.3-${lever}.png`, name);
		report.crops.push({ region: regionName, lever, file: `${out}/crops/${name}.png`, regionBox: region });
	}
	await pair(region, "none", `${out}/stills/desktop-z16.3-none.png`, "all", `${out}/stills/desktop-z16.3-all.png`, `${regionName}-all`);
}

// Numeric analysis of every still, and of the crops themselves.
const LAB = (r, g, b) => {
	const f = (v) => {
		v /= 255;
		return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
	};
	const y = 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
	return y * 903.3 <= 8 ? y * 903.3 : 116 * Math.cbrt(y) - 16;
};
const stillStats = async (file) => {
	const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
	const { width, height, channels } = info;
	const n = width * height;
	const lum = new Float32Array(n);
	let sum = 0, clipped = 0, near = 0;
	for (let i = 0, p = 0; i < data.length; i += channels, p++) {
		const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
		lum[p] = l;
		sum += l;
		if (data[i] >= 254 && data[i + 1] >= 254 && data[i + 2] >= 254) clipped++;
		if (l >= 250) near++;
	}
	let hard = 0, ramp = 0;
	for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
		const p = y * width + x;
		const gx = Math.abs(lum[p + 1] - lum[p - 1]);
		const gy = Math.abs(lum[p + width] - lum[p - width]);
		const g = Math.max(gx, gy);
		if (g > 30) hard++;
		else if (g > 4) ramp++;
	}
	let roof = 0, above96 = 0;
	const ls = [];
	for (let i = 0, p = 0; i < data.length; i += channels, p++) {
		const r = data[i], g = data[i + 1], b = data[i + 2];
		if (Math.max(r, g, b) - Math.min(r, g, b) > 12) continue;
		if (lum[p] < 210) continue;
		const L = LAB(r, g, b);
		roof++;
		ls.push(L);
		if (L > 96) above96++;
	}
	ls.sort((a, b) => a - b);
	return {
		meanLuma: +(sum / n).toFixed(2),
		clippedWhitePct: +((clipped / n) * 100).toFixed(3),
		nearWhitePct: +((near / n) * 100).toFixed(3),
		hardEdgePct: +((hard / n) * 100).toFixed(2),
		rampPct: +((ramp / n) * 100).toFixed(2),
		roofPixels: roof,
		roofL50: ls.length ? +ls[Math.floor(ls.length / 2)].toFixed(1) : null,
		roofL99: ls.length ? +ls[Math.floor(ls.length * 0.99)].toFixed(1) : null,
		roofAbove96Pct: +((above96 / Math.max(1, roof)) * 100).toFixed(2),
	};
};
for (const row of report.stills) row.analysis = await stillStats(row.file);
for (const row of report.stills) {
	if (row.state === "none-again") continue;
	const a = row.analysis;
	log(`still ${row.viewport} ${row.pose} ${row.state}: mean ${a.meanLuma} clip ${a.clippedWhitePct}% hard ${a.hardEdgePct}% ramp ${a.rampPct}% roofL99 ${a.roofL99} above96 ${a.roofAbove96Pct}%`);
}

// Crop statistics: crispness in a 1:1 region, grain in the flattest 40x40 patch.
const cropScore = async (file, region) => {
	const { data, info } = await sharp(file).extract(region).raw().toBuffer({ resolveWithObject: true });
	const { width, height, channels } = info;
	const lum = new Float32Array(width * height);
	for (let i = 0, p = 0; i < data.length; i += channels, p++) lum[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
	let hard = 0, ramp = 0, n = 0;
	for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
		const p = y * width + x;
		const g = Math.max(Math.abs(lum[p + 1] - lum[p - 1]), Math.abs(lum[p + width] - lum[p - width]));
		if (g > 30) hard++;
		else if (g > 4) ramp++;
		n++;
	}
	let min = Infinity, mean = 0, count = 0;
	for (let y = 0; y + 40 <= height; y += 40) for (let x = 0; x + 40 <= width; x += 40) {
		let s = 0, s2 = 0;
		for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) {
			const v = lum[(y + j) * width + x + i];
			s += v; s2 += v * v;
		}
		const m = s / 1600;
		const sd = Math.sqrt(Math.max(0, s2 / 1600 - m * m));
		min = Math.min(min, sd);
		mean += sd;
		count++;
	}
	return { hardEdgePct: +((hard / n) * 100).toFixed(2), rampPct: +((ramp / n) * 100).toFixed(2), patchStdMin: +min.toFixed(2), patchStdMean: +(mean / count).toFixed(2) };
};
report.cropScores = [];
for (const [regionName, region] of CROPS) {
	for (const [stateName] of STATES) {
		const score = await cropScore(`${out}/stills/desktop-z16.3-${stateName}.png`, region);
		report.cropScores.push({ region: regionName, state: stateName, ...score });
		log(`crop ${regionName} ${stateName}: hard ${score.hardEdgePct}% ramp ${score.rampPct}% patchStdMin ${score.patchStdMin} mean ${score.patchStdMean}`);
	}
}

writeFileSync(`${out}/measure.json`, `${JSON.stringify(report, null, 1)}\n`);
log(`wrote ${out}/measure.json`);
await browser.close();

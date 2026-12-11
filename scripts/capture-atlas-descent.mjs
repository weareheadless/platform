#!/usr/bin/env node
/**
 * The descent: how the map reads from 20 km down to the town, step by step, measured.
 *
 *   xvfb-run -a node scripts/capture-atlas-descent.mjs --base http://localhost:4342 --label before
 *
 * Captures a fixed camera (central Tulum, pitch 50, bearing 0) stepping zoom 10 -> 16.5 in
 * 0.25 steps, and — with `--mode path` — the same zoom steps along the opening shot's own
 * pitch path (recorded from the real film, then replayed so every still is a settled pose).
 *
 * For each step it reports the RMS pixel difference from the previous step. A camera
 * descending smoothly changes the frame a little at every step; a feature that switches on
 * at a zoom threshold changes it a lot in one step. Pop = max step / median step, and the
 * worst step against its own neighbours.
 *
 * Cost is measured alongside: buildings drawn, built-up share of the frame (from the
 * projected footprints), per-step PMTiles requests and transfer bytes, and WebGL draw calls
 * for one repaint at each of z13 / z15.8 / z16.3.
 *
 * Artefacts: <out>/<label>/png/*.png, contact sheets, and descent-<label>.json.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const args = Object.fromEntries(
	process.argv.slice(2).reduce((pairs, value, index, list) => {
		if (value.startsWith("--")) pairs.push([value.slice(2), list[index + 1]?.startsWith("--") ? "1" : (list[index + 1] ?? "1")]);
		return pairs;
	}, []),
);
const base = (args.base ?? "http://localhost:4342").replace(/\/$/, "");
const label = args.label ?? "run";
const mode = args.mode ?? "grid"; // grid | path | both
const width = Number(args.width ?? 1440);
const height = Number(args.height ?? 900);
const phone = width < 600;
const pitch = Number(args.pitch ?? 50);
const out = args.out ?? "/home/admin/atlas-live-check/descent";
const dir = `${out}/${label}-${width}`;
mkdirSync(`${dir}/png`, { recursive: true });
const CENTER = (args.center ?? "-87.4636,20.2116").split(",").map(Number); // Tulum's landing coordinate by default
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}";

// ---------------------------------------------------------------------------------------
const median = (values) => {
	const s = [...values].sort((a, b) => a - b);
	return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** RMS difference between two RGBA frames on a common RGB scale (0-255). */
const rms = (a, b) => {
	const n = Math.min(a.length, b.length);
	let sum = 0;
	let count = 0;
	for (let i = 0; i < n; i += 4) {
		const dr = a[i] - b[i];
		const dg = a[i + 1] - b[i + 1];
		const db = a[i + 2] - b[i + 2];
		sum += dr * dr + dg * dg + db * db;
		count += 1;
	}
	return Math.sqrt(sum / (count * 3));
};

const frameOf = async (file) => {
	const { data } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	return data;
};

/** Share of the frame covered by projected footprints, rasterised at 4 px cells. */
const coverageScript = (viewport) => {
	const map = window.__atlasMap.raw;
	const features = map.queryRenderedFeatures([[0, 0], [viewport.w, viewport.h]]).filter((f) => f.source === "heights" && f.sourceLayer === "buildings");
	const cell = 4;
	const cols = Math.ceil(viewport.w / cell);
	const rows = Math.ceil(viewport.h / cell);
	const grid = new Uint8Array(cols * rows);
	const ringsOf = (g) => (g.type === "Polygon" ? g.coordinates : g.type === "MultiPolygon" ? g.coordinates.flat() : []);
	let drawn = 0;
	for (const feature of features) {
		drawn += 1;
		for (const ring of ringsOf(feature.geometry)) {
			const pts = ring.map(([lng, lat]) => map.project([lng, lat]));
			if (pts.length < 3) continue;
			let minY = Infinity, maxY = -Infinity;
			for (const p of pts) { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
			const y0 = Math.max(0, Math.floor(minY / cell));
			const y1 = Math.min(rows - 1, Math.ceil(maxY / cell));
			for (let ry = y0; ry <= y1; ry += 1) {
				const yc = (ry + 0.5) * cell;
				const xs = [];
				for (let i = 0; i < pts.length; i += 1) {
					const p = pts[i], q = pts[(i + 1) % pts.length];
					if ((p.y <= yc && q.y > yc) || (q.y <= yc && p.y > yc)) xs.push(p.x + ((yc - p.y) / (q.y - p.y)) * (q.x - p.x));
				}
				xs.sort((m, n) => m - n);
				for (let k = 0; k + 1 < xs.length; k += 2) {
					const x0 = Math.max(0, Math.floor(xs[k] / cell));
					const x1 = Math.min(cols - 1, Math.ceil(xs[k + 1] / cell));
					for (let rx = x0; rx <= x1; rx += 1) grid[ry * cols + rx] = 1;
				}
			}
		}
	}
	let covered = 0;
	for (let i = 0; i < grid.length; i += 1) covered += grid[i];
	return { drawn, coverage: +(covered / grid.length).toFixed(4) };
};

const BUILDING_LAYERS = ["buildings-flat", "buildings-edge", "buildings-wall", "buildings"];
const setBuildings = (page, visible) =>
	page.evaluate(
		({ ids, visible }) => {
			const map = window.__atlasMap.raw;
			for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
		},
		{ ids: BUILDING_LAYERS, visible },
	);

const pmtilesTotals = () =>
	performance.getEntriesByType("resource")
		.filter((e) => e.name.includes(".pmtiles"))
		.reduce((acc, e) => {
			const name = e.name.split("/").pop().split("?")[0];
			acc[name] = acc[name] ?? { requests: 0, bytes: 0 };
			acc[name].requests += 1;
			acc[name].bytes += e.transferSize || e.encodedBodySize || 0;
			return acc;
		}, {});

const settle = async (page) => {
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 180000 });
	await page.waitForFunction(() => {
		const api = window.__atlasMap;
		return Boolean(api) && api.descending !== true && !api.travelling?.() && !api.raw.isMoving();
	}, null, { timeout: 180000 });
	await page.waitForTimeout(600);
};

/** MapLibre's own idle: every tile for the current view has landed and painted. */
const idle = async (page, timeout = 45000) => {
	await page.evaluate(
		(timeout) =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				let done = false;
				const finish = () => { if (!done) { done = true; resolve(); } };
				if (!map.isMoving() && map.areTilesLoaded()) return finish();
				map.once("idle", finish);
				setTimeout(finish, timeout);
			}),
		timeout,
	);
	await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};

/** One painted frame after a layout change: the repaint is asynchronous on software GL. */
const repaint = async (page) => {
	await page.evaluate(
		() =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				let done = false;
				const finish = () => { if (!done) { done = true; resolve(); } };
				map.once("render", () => requestAnimationFrame(() => requestAnimationFrame(finish)));
				map.triggerRepaint();
				setTimeout(finish, 8000);
			}),
	);
};

const drawCalls = (page) =>
	page.evaluate(
		() =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				window.__glCalls = 0;
				let done = false;
				const finish = () => {
					if (done) return;
					done = true;
					resolve(window.__glCalls);
				};
				// One frame, counted: reset, repaint, snapshot at the frame's own `render` event.
				// Waiting past that event lets a second frame in and doubles the number.
				map.once("render", finish);
				map.triggerRepaint();
				setTimeout(finish, 8000);
			}),
	);

/** Median wall-clock time of one forced repaint. Software GL, so this is a delta, never a rate. */
const repaintMs = (page, runs = 5) =>
	page.evaluate(
		(runs) =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				const times = [];
				const once = () =>
					new Promise((done) => {
						const t0 = performance.now();
						map.once("render", () => {
							// The queue is drained on the next frame; one rAF later is the painted frame.
							requestAnimationFrame(() => done(performance.now() - t0));
						});
						map.triggerRepaint();
					});
				(async () => {
					for (let i = 0; i < runs; i += 1) times.push(await once());
					times.sort((a, b) => a - b);
					resolve(+times[Math.floor(times.length / 2)].toFixed(1));
				})();
			}),
		runs,
	);

// ---------------------------------------------------------------------------------------
const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"],
});
const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
// Count GL draw calls per repaint, and record the opening shot's own camera poses.
await context.addInitScript(() => {
	window.__glCalls = 0;
	const bump = () => { window.__glCalls = (window.__glCalls ?? 0) + 1; };
	for (const proto of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
		if (!proto) continue;
		for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
			const original = proto.prototype[name];
			if (!original) continue;
			proto.prototype[name] = function (...rest) {
				bump();
				return original.apply(this, rest);
			};
		}
	}
	window.__trace = [];
	let last = 0;
	const sample = () => {
		const api = window.__atlasMap;
		const now = performance.now();
		if (!api || now - last < 50) return;
		last = now;
		const m = api.raw;
		const c = m.getCenter();
		window.__trace.push({ t: +now.toFixed(0), lng: c.lng, lat: c.lat, z: +m.getZoom().toFixed(4), pitch: +m.getPitch().toFixed(3), bearing: +m.getBearing().toFixed(3), flight: Boolean(api.descending) });
	};
	const attach = () => {
		if (!window.__atlasMap) return requestAnimationFrame(attach);
		window.__atlasMap.raw.on("move", sample);
		sample();
	};
	requestAnimationFrame(attach);
});

const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });

// The opening shot only starts from the discovery entry, so path mode pays for it once and
// replays the recorded poses; grid mode never starts it.
let trace = [];
if (mode === "path" || mode === "both") {
	await page.locator("[data-entry-city][data-city-name='Tulum']").first().click();
	await page.waitForFunction(() => window.__atlasMap?.descending === true, null, { timeout: 180000 }).catch(() => {});
	await page.waitForFunction(() => window.__atlasMap?.descending !== true, null, { timeout: 240000 }).catch(() => {});
	await page.waitForTimeout(1500);
	trace = await page.evaluate(() => window.__trace);
}
await settle(page);
await page.addStyleTag({ content: HIDE });
await page.waitForTimeout(400);

const stepTo = async (center, zoom, p, bearing = 0) => {
	await page.evaluate(({ center, zoom, p, bearing }) => window.__atlasMap.raw.jumpTo({ center, zoom, pitch: p, bearing }), { center, zoom, p, bearing });
	await idle(page);
};

const shot = async (name) => {
	const file = `${dir}/png/${name}.png`;
	await page.screenshot({ path: file, type: "png" });
	const metrics = await page.evaluate(coverageScript, { w: width, h: height });
	return { file, ...metrics };
};

// ---------------------------------------------------------------------------------------
const steps = [];
const SHEET_ZOOMS = [13.0, 13.4, 13.8, 14.2, 14.6, 15.0, 15.8, 16.3];
const zooms = [];
if (mode === "sheet") zooms.push(...SHEET_ZOOMS);
else for (let z = Number(args.from ?? 10); z <= Number(args.to ?? 16.5) + 1e-9; z += 0.25) zooms.push(+z.toFixed(2));

/** The building layer's own contribution to the frame: visible minus bare, per pixel. */
const contribution = (withBuildings, bare) => {
	const n = Math.min(withBuildings.length, bare.length);
	const out = new Uint8Array(n);
	let painted = 0;
	for (let i = 0; i < n; i += 4) {
		const dr = Math.abs(withBuildings[i] - bare[i]);
		const dg = Math.abs(withBuildings[i + 1] - bare[i + 1]);
		const db = Math.abs(withBuildings[i + 2] - bare[i + 2]);
		if (dr + dg + db > 9) painted += 1;
		out[i] = dr;
		out[i + 1] = dg;
		out[i + 2] = db;
		out[i + 3] = 255;
	}
	return { image: out, share: painted / (n / 4) };
};

const captureRun = async (name, poses) => {
	const rows = [];
	let previous = null;
	let previousContribution = null;
	for (let i = 0; i < poses.length; i += 1) {
		const pose = poses[i];
		await stepTo(pose.center, pose.zoom, pose.pitch, pose.bearing);
		const before = await page.evaluate(pmtilesTotals);
		const calls = await drawCalls(page);
		const after = await page.evaluate(pmtilesTotals);
		const bytes = {};
		for (const [key, value] of Object.entries(after)) {
			const delta = value.bytes - (before[key]?.bytes ?? 0);
			const requests = value.requests - (before[key]?.requests ?? 0);
			if (delta > 0 || requests > 0) bytes[key] = { requests, bytes: delta };
		}
		const file = await shot(`${name}-z${pose.zoom.toFixed(2)}`);
		await setBuildings(page, false);
		await repaint(page);
		const bare = `${dir}/png/${name}-z${pose.zoom.toFixed(2)}-bare.png`;
		await page.screenshot({ path: bare, type: "png" });
		await setBuildings(page, true);
		await repaint(page);
		const frame = await frameOf(file.file);
		const bareFrame = await frameOf(bare);
		const built = contribution(frame, bareFrame);
		const r = previous ? rms(previous, frame) : null;
		// The building layer's own change since the last step, isolated from the ground's flow.
		const contributionStep = previousContribution ? rms(previousContribution, built.image) : null;
		previous = frame;
		previousContribution = built.image;
		rows.push({
			zoom: +pose.zoom.toFixed(2),
			pitch: +pose.pitch.toFixed(1),
			step: r === null ? null : +r.toFixed(3),
			contributionStep: contributionStep === null ? null : +contributionStep.toFixed(3),
			buildings: file.drawn,
			coverage: file.coverage,
			buildingShare: +built.share.toFixed(4),
			drawCalls: calls,
			tiles: bytes,
			png: file.file,
			bare,
		});
		console.log(
			`${name} z${pose.zoom.toFixed(2)} pitch${pose.pitch.toFixed(0)} rms=${r === null ? "-" : r.toFixed(2)} built=${contributionStep === null ? "-" : contributionStep.toFixed(2)} share=${(built.share * 100).toFixed(1)}% footprints=${file.drawn} calls=${calls}`,
		);
	}
	return rows;
};

/** The opening shot's own path: the recorded pose at each zoom step (linear in zoom). */
const pathPoses = () => {
	if (!trace.length) return [];
	const byZoom = [];
	for (const step of zooms) {
		let pose = null;
		for (let i = 1; i < trace.length; i += 1) {
			if (trace[i - 1].z <= step && trace[i].z >= step) {
				const a = trace[i - 1], b = trace[i];
				const f = (step - a.z) / (b.z - a.z || 1);
				pose = { center: [a.lng + (b.lng - a.lng) * f, a.lat + (b.lat - a.lat) * f], zoom: step, pitch: a.pitch + (b.pitch - a.pitch) * f, bearing: a.bearing + (b.bearing - a.bearing) * f };
				break;
			}
		}
		if (pose) byZoom.push(pose);
	}
	return byZoom;
};

if (!args["skip-capture"] && mode === "sheet") {
	const poses = zooms.map((z) => ({ center: CENTER, zoom: z, pitch, bearing: 0 }));
	steps.push(...(await captureRun("grid", poses)));
}
if (!args["skip-capture"] && (mode === "grid" || mode === "both")) {
	const poses = zooms.map((z) => ({ center: CENTER, zoom: z, pitch, bearing: 0 }));
	steps.push(...(await captureRun("grid", poses)));
}
if (!args["skip-capture"] && (mode === "path" || mode === "both")) {
	const poses = pathPoses();
	if (!poses.length) console.log("path: no trace recorded, skipped");
	else steps.push(...(await captureRun("path", poses)));
}

// Idle gate: the camera is at rest, nothing may repaint. (Once per build, not per sheet.)
const full = mode !== "sheet" && !args["skip-cost"];
let idleBefore = 0, idleAfter = 0, cost = {}, easeCost = [];
if (full) {
await idle(page);
await page.waitForTimeout(1200);
idleBefore = await page.evaluate(() => window.__atlasRenders ?? 0);
await page.waitForTimeout(4000);
idleAfter = await page.evaluate(() => window.__atlasRenders ?? 0);

// Draw-call cost at three named poses.
const costPoses = [
	{ name: "z13", zoom: 13, pitch },
	{ name: "z13.6", zoom: 13.6, pitch },
	{ name: "z14.0", zoom: 14, pitch },
	{ name: "z15.8", zoom: 15.8, pitch: 52 },
	{ name: "z16.3", zoom: 16.3, pitch: 60 },
];
for (const pose of costPoses) {
	await stepTo(CENTER, pose.zoom, pose.pitch, 0);
	const calls = await drawCalls(page);
	const counts = await page.evaluate((v) => {
		const map = window.__atlasMap.raw;
		const inView = map.queryRenderedFeatures([[0, 0], [v.w, v.h]]).filter((f) => f.source === "heights" && f.sourceLayer === "buildings");
		return { footprints: inView.length };
	}, { w: width, h: height });
	const msWith = await repaintMs(page);
	await setBuildings(page, false);
	await repaint(page);
	const msWithout = await repaintMs(page);
	await setBuildings(page, true);
	await repaint(page);
	cost[pose.name] = { drawCalls: calls, ...counts, repaintMs: msWith, repaintMsGroundOnly: msWithout, repaintDeltaMs: +(msWith - msWithout).toFixed(1) };
	console.log(`cost ${pose.name}: ${calls} draw calls, ${counts.footprints} footprints, repaint ${msWith} ms (ground only ${msWithout} ms)`);
}

// The cost a zoom-interpolated height would add, compared with the interpolation the style
// already ships. Three 2 s eases at the same pitch: through the new ramp (13.2 -> 14.4), through
// the style's long-standing height curve (15.4 -> 16.6), and through the constant curve
// (17.4 -> 18.6). If the ramp is not a new cost, the first two cost the same.
const ease = async (from, to) => {
	await stepTo(CENTER, from, pitch, 0);
	const result = await page.evaluate(
		async ({ to }) => {
			const map = window.__atlasMap.raw;
			let frames = 0;
			const onRender = () => { frames += 1; };
			map.on("render", onRender);
			const t0 = performance.now();
			await new Promise((resolve) => {
				map.easeTo({ zoom: to, duration: 2000, easing: (t) => t });
				map.once("moveend", resolve);
				setTimeout(resolve, 6000);
			});
			const elapsed = performance.now() - t0;
			map.off("render", onRender);
			return { frames, ms: +elapsed.toFixed(0), msPerFrame: +(elapsed / Math.max(frames, 1)).toFixed(1) };
		},
		{ to },
	);
	return { from, to, ...result };
};
easeCost = [await ease(13.2, 14.4), await ease(15.4, 16.6), await ease(17.4, 18.6)];
console.log("ease cost", JSON.stringify(easeCost));
}

// Gate 2 — truth at arrival: at the zoom the ramp completes, the drawn height is the archive's.
const truthAt = async (zoom, p = pitch) => {
	// A fill-extrusion's height is baked into its bucket geometry when the layer re-tessellates,
	// and that happens when the zoom *changes*, not when the camera is told to stay put. A
	// `jumpTo` (or an ease from the pose to itself) can therefore leave a bucket built at the
	// previous zoom, so the honest test descends into the pose with a real move and samples the
	// frame it settles on — the same thing the flight does.
	await page.evaluate(
		({ center, zoom, p }) =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				map.jumpTo({ center, zoom: zoom - 0.5, pitch: p, bearing: 0 });
				const done = () => setTimeout(resolve, 500);
				map.once("moveend", done);
				map.easeTo({ center, zoom, duration: 600 });
				setTimeout(done, 8000);
			}),
		{ center: CENTER, zoom, p },
	);
	return page.evaluate(({ w, h, zoom }) => {
		const map = window.__atlasMap.raw;
		const style = map.getStyle();
		const wallExpr = JSON.stringify(style.layers.find((l) => l.id === "buildings-wall")?.paint?.["fill-extrusion-height"] ?? null);
		const capExpr = JSON.stringify(style.layers.find((l) => l.id === "buildings")?.paint?.["fill-extrusion-height"] ?? null);
		const wallMinzoom = style.layers.find((l) => l.id === "buildings-wall")?.minzoom ?? 0;
		const m = map.getZoom();
		const volume = (z) => (z <= 14 ? 2.6 : z <= 15.5 ? 2.6 + ((z - 14) / 1.5) * (1.9 - 2.6) : z <= 16.6 ? 1.9 + ((z - 15.5) / 1.1) * (1.3 - 1.9) : z <= 17.4 ? 1.3 + ((z - 16.6) / 0.8) * (1 - 1.3) : 1);
		const features = map.queryRenderedFeatures([[0, 0], [w, h]]).filter((f) => f.source === "heights" && f.sourceLayer === "buildings");
		// Evaluate the paint expression the way MapLibre would, for the zoom it is drawn at.
		const evaluate = (node, props, zoom) => {
			if (typeof node === "number") return node;
			if (typeof node === "string") return node;
			if (Array.isArray(node)) {
				const [op, ...rest] = node;
				if (op === "get") return props[rest[0]];
				if (op === "coalesce") { for (const r of rest) { const v = evaluate(r, props, zoom); if (v !== null && v !== undefined) return v; } return null; }
				if (op === "max") return Math.max(...rest.map((r) => evaluate(r, props, zoom)));
				if (op === "min") return Math.min(...rest.map((r) => evaluate(r, props, zoom)));
				if (op === "*") return rest.map((r) => evaluate(r, props, zoom)).reduce((a, b) => a * b, 1);
				if (op === "+") return rest.map((r) => evaluate(r, props, zoom)).reduce((a, b) => a + b, 0);
				if (op === "-") return evaluate(rest[0], props, zoom) - evaluate(rest[1], props, zoom);
				if (op === "/") return evaluate(rest[0], props, zoom) / evaluate(rest[1], props, zoom);
				if (op === "case") { for (let i = 0; i + 1 < rest.length; i += 2) { if (evaluate(rest[i], props, zoom)) return evaluate(rest[i + 1], props, zoom); } return rest.length % 2 ? evaluate(rest[rest.length - 1], props, zoom) : null; }
				if (op === "==") return evaluate(rest[0], props, zoom) === evaluate(rest[1], props, zoom);
				if (op === "zoom") return zoom;
				if (op === "interpolate") {
					const input = evaluate(rest[1], props, zoom);
					const stops = [];
					for (let i = 2; i + 1 < rest.length; i += 2) stops.push([evaluate(rest[i], props, zoom), evaluate(rest[i + 1], props, zoom)]);
					stops.sort((a, b) => a[0] - b[0]);
					if (input <= stops[0][0]) return stops[0][1];
					if (input >= stops[stops.length - 1][0]) return stops[stops.length - 1][1];
					for (let i = 1; i < stops.length; i += 1) {
						if (input <= stops[i][0]) {
							const [x0, y0] = stops[i - 1], [x1, y1] = stops[i];
							if (x1 === x0) return y1;
							return y0 + ((input - x0) / (x1 - x0)) * (y1 - y0);
						}
					}
				}
				return null;
			}
			return null;
		};
		const wall = JSON.parse(wallExpr ?? "null");
		const cap = JSON.parse(capExpr ?? "null");
		const samples = [];
		for (const feature of features.slice(0, 120)) {
			const archive = Number(feature.properties.height ?? 6);
			const props = { height: feature.properties.height, roof: feature.properties.roof, wall: feature.properties.wall };
			const drawnWall = wall ? evaluate(wall, props, m) : null;
			const drawnCap = cap ? evaluate(cap, props, m) : null;
			const expected = Math.max(archive, 3) * volume(m);
			samples.push({
				archive,
				expected: +expected.toFixed(4),
				wall: drawnWall === null ? null : +drawnWall.toFixed(4),
				cap: drawnCap === null ? null : +drawnCap.toFixed(4),
				dWall: drawnWall === null ? null : +(drawnWall - expected).toFixed(4),
				dCap: drawnCap === null ? null : +(drawnCap - expected - 0.25).toFixed(4),
			});
		}
		const walls = samples.filter((s) => s.dWall !== null);
		return {
			zoom: +m.toFixed(2),
			layerMinzoom: wallMinzoom,
			samples: samples.length,
			compared: walls.length,
			maxAbsWallError: walls.length ? +Math.max(...walls.map((s) => Math.abs(s.dWall))).toFixed(5) : null,
			maxAbsCapError: samples.filter((s) => s.dCap !== null).length ? +Math.max(...samples.filter((s) => s.dCap !== null).map((s) => Math.abs(s.dCap))).toFixed(5) : null,
			wallExpr,
			capExpr,
		};
	}, { w: width, h: height, zoom });
};
const truth = { atRampEnd: await truthAt(Number(args["ramp-end"] ?? 14.2), pitch), atArrival: await truthAt(16.3, 60) };

// Gate 2, measured on pixels rather than on an expression: at the zoom the ramp completes, swap
// the extrusion heights (and the flat fill's opacity) back to the shipped expressions and diff
// the frame. Zero changed pixels means the drawn geometry at and above that zoom is the shipped
// geometry — no permanent fake height, and no eye-of-the-beholder. The same swap at z13.8 must
// change the frame, which is what proves the ramp is working below it.
const SHIPPED = {
	wall: ["interpolate", ["linear"], ["zoom"], 14, ["*", ["max", ["coalesce", ["get", "height"], 6], 3], 2.6], 15.5, ["*", ["max", ["coalesce", ["get", "height"], 6], 3], 1.9], 16.6, ["*", ["max", ["coalesce", ["get", "height"], 6], 3], 1.3], 17.4, ["max", ["coalesce", ["get", "height"], 6], 3]],
	cap: ["interpolate", ["linear"], ["zoom"], 14, ["+", ["*", ["max", ["coalesce", ["get", "height"], 6], 3], 2.6], 0.25], 15.5, ["+", ["*", ["max", ["coalesce", ["get", "height"], 6], 3], 1.9], 0.25], 16.6, ["+", ["*", ["max", ["coalesce", ["get", "height"], 6], 3], 1.3], 0.25], 17.4, ["+", ["max", ["coalesce", ["get", "height"], 6], 3], 0.25]],
};

const swapToShipped = (page, shipped) =>
	page.evaluate(
		(shipped) => {
			const map = window.__atlasMap.raw;
			window.__saved = {
				wall: map.getPaintProperty("buildings-wall", "fill-extrusion-height"),
				cap: map.getPaintProperty("buildings", "fill-extrusion-height"),
			};
			map.setPaintProperty("buildings-wall", "fill-extrusion-height", shipped.wall);
			map.setPaintProperty("buildings", "fill-extrusion-height", shipped.cap);
		},
		shipped,
	);
const swapToNew = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		if (!window.__saved) return;
		map.setPaintProperty("buildings-wall", "fill-extrusion-height", window.__saved.wall);
		map.setPaintProperty("buildings", "fill-extrusion-height", window.__saved.cap);
	});

/** A screenshot that is stable: two consecutive frames identical, or six tries. */
const stableShot = async (page, file, tries = 6) => {
	let previous = null;
	for (let i = 0; i < tries; i += 1) {
		await page.screenshot({ path: file, type: "png" });
		const frame = await frameOf(file);
		if (previous && rms(previous, frame) < 0.05) return { file, passes: i + 1 };
		previous = frame;
		await page.waitForTimeout(700);
	}
	return { file, passes: tries };
};

const abAt = async (zoom, p) => {
	await truthAt(zoom, p);
	const a = `${dir}/png/ab-z${zoom.toFixed(2)}-new.png`;
	const b = `${dir}/png/ab-z${zoom.toFixed(2)}-shipped.png`;
	const shotA = await stableShot(page, a);
	await swapToShipped(page, SHIPPED);
	await repaint(page);
	const shotB = await stableShot(page, b);
	await swapToNew(page);
	await repaint(page);
	const left = await frameOf(a);
	const right = await frameOf(b);
	let changed = 0;
	let max = 0;
	for (let i = 0; i < Math.min(left.length, right.length); i += 4) {
		const d = Math.max(Math.abs(left[i] - right[i]), Math.abs(left[i + 1] - right[i + 1]), Math.abs(left[i + 2] - right[i + 2]));
		if (d > 2) changed += 1;
		if (d > max) max = d;
	}
	const pixels = Math.min(left.length, right.length) / 4;
	return { zoom, changed, share: +(changed / pixels).toFixed(5), maxChannelDiff: max, settlePasses: [shotA.passes, shotB.passes], a, b };
};
const ab = { atRampEnd: await abAt(Number(args["ramp-end"] ?? 14.2), pitch), midRamp: await abAt(13.8, pitch), atArrival: await abAt(16.3, 60) };

const popOf = (rows, key, label) => {
	const diffs = rows.filter((r) => r[key] !== null && r[key] !== undefined).map((r) => r[key]);
	const med = median(diffs);
	const max = Math.max(...diffs);
	const worst = rows
		.map((row, i) => {
			if (row[key] === null || row[key] === undefined) return null;
			const neighbours = [rows[i - 1]?.[key], rows[i + 1]?.[key]].filter((v) => typeof v === "number");
			const mean = neighbours.reduce((a, b) => a + b, 0) / (neighbours.length || 1);
			return { zoom: row.zoom, step: row[key], neighbourMean: +mean.toFixed(3), ratio: mean ? +(row[key] / mean).toFixed(2) : null };
		})
		.filter(Boolean);
	return {
		metric: label,
		steps: diffs.length,
		medianStep: +med.toFixed(3),
		maxStep: +max.toFixed(3),
		pop: +(max / med).toFixed(2),
		worstStepOverNeighbours: worst.reduce((a, b) => (b.ratio !== null && (a === null || b.ratio > a.ratio) ? b : a), null),
		overNeighbourLimit: worst.filter((w) => w.ratio !== null && w.ratio > 1.5),
	};
};

const pop = (rows) => {
	const chart = rows.map((r) => ({ zoom: r.zoom, rms: r.step, contribution: r.contributionStep, footprints: r.buildings, coverage: r.coverage, buildingShare: r.buildingShare }));
	// How concentrated the town's arrival is: the largest single-step gain in built-up share,
	// over the share reached by the end of the arrival window (z14.9). 1.0 = the whole town
	// appears in one step; 0.2 = it spreads over five.
	const share = (z) => rows.find((r) => r.zoom === z)?.buildingShare ?? null;
	const end = share(14.75) ?? 0;
	const gains = [];
	for (let i = 1; i < rows.length; i += 1) gains.push(+(rows[i].buildingShare - rows[i - 1].buildingShare).toFixed(4));
	return {
		// The brief's literal metric: consecutive frames of the whole map. It is dominated by the
		// ground's own flow (a 0.25 zoom step is a 19% scale change), so the isolated series below
		// is what says whether a feature switched on.
		frame: popOf(rows, "step", "whole frame"),
		// The building layers' own contribution, visible minus bare, step to step. This is the pop
		// the owner sees: empty until a zoom gate, then a city. Identically zero below the gate,
		// so its max/median is unbounded before the change and that is the finding.
		buildings: popOf(rows, "contributionStep", "building contribution"),
		arrival: {
			shareAt1475: +end.toFixed(4),
			largestGainStep: Math.max(...gains),
			largestGainAt: rows[gains.indexOf(Math.max(...gains)) + 1]?.zoom ?? null,
			concentration: end > 0 ? +(Math.max(...gains) / end).toFixed(2) : null,
			firstNonZeroShareAt: rows.find((r) => r.buildingShare > 0.001)?.zoom ?? null,
		},
		curve: chart,
	};
};


// Contact sheets for the eight review zooms.
const sheetZooms = [13.0, 13.4, 13.8, 14.2, 14.6, 15.0, 15.8, 16.3];
const sheet = async (name) => {
	const pick = sheetZooms
		.map((z) => steps.find((row) => row.zoom === z))
		.filter(Boolean);
	if (pick.length < sheetZooms.length) return null;
	const tileW = Math.round(width / 2);
	const tileH = Math.round(height / 2);
	const composites = [];
	for (let i = 0; i < pick.length; i += 1) {
		const buf = await sharp(pick[i].png).resize(tileW, tileH).toBuffer();
		composites.push({ input: buf, left: (i % 2) * tileW, top: Math.floor(i / 2) * tileH });
	}
	const file = `${dir}/${name}-sheet.jpg`;
	await sharp({ create: { width: tileW * 2, height: tileH * 4, channels: 3, background: "#fff" } })
		.composite(composites)
		.jpeg({ quality: 82 })
		.toFile(file);
	return file;
};
const sheetFile = await sheet(`descent-${width}`);

const report = {
	label,
	base,
	mode,
	viewport: { width, height },
	pitch,
	browser: await browser.version(),
	errors,
	pop: pop(steps),
	idle: { before: idleBefore, after: idleAfter, renders: idleAfter - idleBefore },
	cost,
	truth,
	ab,
	easeCost,
	trace: { samples: trace.length, span: trace.length ? [trace[0].z, trace[trace.length - 1].z] : null },
	sheet: sheetFile,
	steps,
};
writeFileSync(`${dir}/descent-${label}.json`, JSON.stringify(report, null, 1));
console.log(
	JSON.stringify(
		{
			framePop: report.pop.frame.pop,
			buildingPop: report.pop.buildings.pop,
			frame: { median: report.pop.frame.medianStep, max: report.pop.frame.maxStep },
			buildings: { median: report.pop.buildings.medianStep, max: report.pop.buildings.maxStep, worst: report.pop.buildings.worstStepOverNeighbours, over: report.pop.buildings.overNeighbourLimit.map((o) => `${o.zoom}:${o.ratio}`) },
			arrival: report.pop.arrival,
			easeCost,
			idle: report.idle,
			truth,
			ab,
			cost,
			errors,
		},
		null,
		1,
	),
);
await browser.close();

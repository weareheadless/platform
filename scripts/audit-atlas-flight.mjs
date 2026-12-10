/**
 * The opening shot, recorded in real time and checked against what the camera actually did.
 *
 * A screenshot loop cannot judge motion: each capture on this box takes seconds, so the
 * frames land wherever they land and two of them can be the same pose. This records video
 * continuously and samples the live camera from the map's own `move` events, then asserts
 * the properties the shot is supposed to have:
 *
 *   - it never stands still between the ends (any channel counts: the orbit holds its
 *     height while it circles, and that is a beat, not a stop);
 *   - it gets close and stays there long enough to look;
 *   - it changes heading, so the same blocks are seen from more than one side;
 *   - property pins are up while the camera is still flying;
 *   - the map renders nothing once the shot has ended.
 *
 *   xvfb-run -a node scripts/audit-atlas-flight.mjs [base] [out] [city|phone|hood|late|reduced]
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const { chromium } = createRequire("/home/admin/shot/")("playwright");
const base = process.argv[2] ?? "http://localhost:4341";
const out = process.argv[3] ?? "/home/admin/atlas-live-check/continuous-flight";
const scenario = process.argv[4] ?? "city";
mkdirSync(out, { recursive: true });
const phone = scenario === "phone";
const reduced = scenario === "reduced";
const width = phone ? 390 : 1440;
const height = phone ? 844 : 900;

/** Installed on every document: the reduced-motion entry is a real navigation. */
const install = () => {
	window.__flightAudit = [];
	let last = 0;
	function sample() {
		const now = performance.now();
		const api = window.__atlasMap;
		if (api && now - last >= 60) {
			last = now;
			const m = api.raw;
			const p = m.getCenter();
			const pins = [...document.querySelectorAll(".cw__pin:not([hidden])")].filter(
				(node) => Number(node.querySelector(".cw__pin__marker")?.style.opacity) > 0,
			);
			window.__flightAudit.push({
				t: now,
				lng: p.lng,
				lat: p.lat,
				z: m.getZoom(),
				pitch: m.getPitch(),
				bearing: m.getBearing(),
				flight: Boolean(api.descending),
				pins: pins.length,
			});
		}
	}
	function attach() {
		if (!window.__atlasMap) return requestAnimationFrame(attach);
		window.__atlasMap.raw.on("move", sample);
		sample();
	}
	requestAnimationFrame(attach);
};

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
try {
	const context = await browser.newContext({
		viewport: { width, height },
		reducedMotion: reduced ? "reduce" : "no-preference",
		recordVideo: { dir: out, size: { width, height } },
	});
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto(`${base}/explore`, { waitUntil: "networkidle", timeout: 180000 });
	await page.evaluate(install);
	await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
	// Reduced motion and the deep-link paths may swap the document; wait for it before
	// touching the map, and re-install the sampler on the new one.
	await page.waitForLoadState("domcontentloaded").catch(() => {});
	await page.waitForFunction(() => window.__atlasMap, null, { timeout: 180000 });
	await page.evaluate(install);
	let action = null;
	if (!reduced) {
		await page.waitForFunction(() => window.__atlasMap?.descending === true, null, { timeout: 120000 });
		if (scenario === "hood" || scenario === "late") {
			const at = scenario === "late" ? 14000 : 8000;
			await page.waitForFunction(
				(ms) => performance.now() - performance.getEntriesByName("atlas:descent-start")[0].startTime >= ms,
				at,
				{ timeout: 90000 },
			);
			// Clicked in the page: Playwright's actionability wait would consume the rest of
			// the shot on software GL and test a post-flight selection instead.
			action = await page.evaluate(() => {
				const duringFlight = Boolean(window.__atlasMap?.descending);
				const at = performance.now();
				document.querySelector('.cw__hood[href*="hood=aldea"]').click();
				return { duringFlight, at };
			});
			assert.equal(action.duringFlight, true, "the neighbourhood choice must happen during the shot");
		}
		await page.waitForFunction(() => performance.getEntriesByName("atlas:arrival-settled").length, null, { timeout: 180000 });
	} else {
		await page.waitForFunction(() => document.querySelector(".ca-map.is-live"), null, { timeout: 180000 });
	}
	await page.waitForFunction(() => window.__atlasMap?.raw?.loaded(), null, { timeout: 90000 });
	await page.waitForTimeout(1500);
	const renders = await page.evaluate(() => window.__atlasMap.renders());
	await page.waitForTimeout(2000);
	const result = await page.evaluate(() => {
		const api = window.__atlasMap;
		return {
			samples: window.__flightAudit ?? [],
			marks: Object.fromEntries(performance.getEntriesByType("mark").map((m) => [m.name, Math.round(m.startTime)])),
			camera: api.camera(),
			renders: api.renders(),
			pins: api.pins(),
			overflow: document.documentElement.scrollWidth > innerWidth,
		};
	});
	result.idleRenders = result.renders - renders;
	result.errors = errors;
	result.action = action;
	const video = page.video();
	await page.screenshot({ path: `${out}/${scenario}-end.png` });
	await context.close();
	await video.saveAs(`${out}/${scenario}.webm`);
	writeFileSync(`${out}/${scenario}.json`, JSON.stringify(result, null, 2));
	assert.deepEqual(errors, []);
	assert.equal(result.overflow, false);
	const flying = result.samples.filter((s) => s.flight);
	const start = result.marks["atlas:descent-start"];
	const end = result.marks["atlas:arrival-settled"];
	if (!reduced) {
		// No interior stop: on every quarter-second, something has to be moving. The orbit
		// holds its height on purpose, so a zoom-only test would call the good beat a stop.
		const inside = flying.filter((s) => s.t > start + 1500 && s.t < end - 1500);
		let quietest = Infinity;
		for (let i = 1; i < inside.length; i += 1) {
			const a = inside[i - 1];
			const b = inside[i];
			const dt = (b.t - a.t) / 1000;
			// The map raises `move` twice on some frames; a repeat is not a measurement.
			if (dt < 0.05) continue;
			const ground = Math.hypot((b.lng - a.lng) * 98_000, (b.lat - a.lat) * 110_574) / dt;
			const motion = Math.max(ground, (Math.abs(b.z - a.z) / dt) * 400, (Math.abs(b.bearing - a.bearing) / dt) * 60);
			quietest = Math.min(quietest, motion);
		}
		assert.ok(quietest > 6, `the shot never stands still: quietest moment moved ${quietest.toFixed(1)}`);
		const closest = Math.max(...inside.map((s) => s.z));
		const steepest = Math.max(...inside.map((s) => s.pitch));
		const sweep = Math.max(...inside.map((s) => s.bearing)) - Math.min(...inside.map((s) => s.bearing));
		// A choice made after the close pass has already happened cannot unfold it again;
		// the other cases must contain the whole pass.
		if (scenario !== "late") {
			assert.ok(closest >= (phone ? 15.6 : 15.95), `the camera reaches roof height (z ${closest.toFixed(2)})`);
			assert.ok(steepest >= (phone ? 57 : 59), `the camera looks down on roofs (pitch ${steepest.toFixed(1)})`);
			assert.ok(sweep >= 27, `the close pass turns to show different sides (${sweep.toFixed(1)}°)`);
		}
		assert.ok(flying.some((s) => s.pins > 0), "property pins rise while the camera is still flying");
	}
	assert.ok(result.idleRenders <= 2, `the settled map renders nothing (${result.idleRenders} renders in 2 s)`);

	// The glide and the climb-out, measured on the camera the recording actually sampled rather
	// than on the authored spline. This is the whole point of recording: the owner does not
	// accept endpoint checks for motion.
	const startS = start / 1000;
	const endS = end / 1000;
	const trace = [];
	for (const sample of result.samples) {
		if (!sample.flight) continue;
		const t = sample.t / 1000;
		if (trace.length && t - trace.at(-1).t < 0.005) trace[trace.length - 1] = { ...sample, t };
		else trace.push({ ...sample, t });
	}
	const interpolate = (t) => {
		if (!trace.length) return null;
		if (t < trace[0].t - 0.001 || t > trace.at(-1).t + 0.001) return null;
		let i = 1;
		while (i < trace.length && trace[i].t < t) i += 1;
		const a = trace[i - 1];
		const b = trace[i] ?? a;
		const u = b.t - a.t ? (t - a.t) / (b.t - a.t) : 0;
		return {
			lng: a.lng + (b.lng - a.lng) * u,
			lat: a.lat + (b.lat - a.lat) * u,
			z: a.z + (b.z - a.z) * u,
			pitch: a.pitch + (b.pitch - a.pitch) * u,
			bearing: a.bearing + (b.bearing - a.bearing) * u,
		};
	};
	const moved = (a, b) => Math.hypot((b.lng - a.lng) * 98_040, (b.lat - a.lat) * 110_574);
	/**
	 * A window is only measurable if the renderer was actually painting through it. On this
	 * software stack a tile load can freeze the map for a second or more: `jumpTo` stops being
	 * called, so the recorded pose stands still while the shot would not have. That window is
	 * unmeasurable rather than slow, and it is counted, not quietly dropped.
	 */
	const measured = (a, b) => {
		const inside = trace.filter((sample) => sample.t >= a - 0.01 && sample.t <= b + 0.01);
		if (inside.length < 3) return false;
		for (let i = 1; i < inside.length; i += 1) if (inside[i].t - inside[i - 1].t > 0.4) return false;
		return true;
	};
	let glideLeast = Infinity;
	let glideWindows = 0;
	let glideSkipped = 0;
	for (let t = trace[0]?.t ?? 0; t + 0.5 <= startS + 5.01; t += 0.5) {
		const a = interpolate(t);
		const b = interpolate(t + 0.5);
		if (!a || !b || !measured(t, t + 0.5)) {
			if (a && b) glideSkipped += 1;
			continue;
		}
		glideLeast = Math.min(glideLeast, moved(a, b));
		glideWindows += 1;
	}
	// The climb-out is measured between the real samples and as a total, not in half-second
	// windows: at roof height this software renderer emits a `move` about twice a second, so a
	// half-second window holds one pose and the pose can lag its own timestamp by most of a
	// frame. The fine-grained half-second gates live in scripts/test-atlas-arrival.mjs, where
	// the spline is sampled analytically; here the question is whether the recorded camera
	// betrayed them.
	let climbTravel = 0;
	let climbSlowest = Infinity;
	let climbSlowestAt = null;
	let widening = true;
	let widenedWindows = 0;
	let climbWindows = 0;
	for (let t = endS - 4.8; t + 0.5 <= endS + 0.01; t += 0.5) {
		const a = interpolate(t);
		const b = interpolate(t + 0.5);
		if (!a || !b) continue;
		climbWindows += 1;
		if (b.z < a.z - 0.01) widenedWindows += 1;
		else widening = false;
	}
	for (let i = 1; i < trace.length; i += 1) {
		const a = trace[i - 1];
		const b = trace[i];
		if (b.t < endS - 4.8) continue;
		const dt = b.t - a.t;
		if (dt < 0.2) continue;
		const step = moved(a, b);
		climbTravel += step;
		if (b.t < endS - 1) {
			if (step / dt < climbSlowest) [climbSlowest, climbSlowestAt] = [step / dt, b.t - startS];
		}
	}
	const early = interpolate(startS + 4.4);
	// The zoom's pace over whole seconds, not over single samples: on a software renderer the
	// pose a `move` handler reads can lag its timestamp by most of a frame, so a per-sample rate
	// reports the renderer's jitter rather than the shot's.
	let zoomLeast = 0;
	{
		const from = Math.max(trace[0]?.t ?? 0, startS);
		const to = Math.min(trace.at(-1)?.t ?? 0, endS);
		for (let t = from; t + 1 <= to; t += 1) {
			const a = interpolate(t);
			const b = interpolate(t + 1);
			if (!a || !b) continue;
			zoomLeast = Math.max(zoomLeast, Math.abs(b.z - a.z));
		}
	}
	if (!reduced) {
		assert.ok(glideWindows >= 4, `the recording covers the glide (${glideWindows} half-second windows)`);
		assert.ok(glideLeast >= 40, `the glide travels on screen from the start: ${glideLeast.toFixed(0)} m of ground per half second, least of ${glideWindows} windows`);
		assert.ok(early && early.pitch < 32, `the opening stays shallow on screen (pitch ${early ? early.pitch.toFixed(1) : "?"} deg at 4.4 s)`);
		assert.ok(zoomLeast < 1.1, `no step in the zoom on screen (${zoomLeast.toFixed(2)} levels in the busiest second)`);
		// Over the final 4.8 s the camera has to cover real ground, at real speed, and it may not
		// stand still under a moving lens. The plan flies 1.1 km at 180-380 m/s and flares to a
		// stop; the sampled recording has to show that flight, not a widening.
		assert.ok(climbTravel >= 600, `the climb-out flies across the ground (${Math.round(climbTravel)} m travelled in the last 4.8 s)`);
		assert.ok(climbSlowest >= 50, `and never hovers under a moving lens (slowest ${climbSlowest.toFixed(0)} m/s at ${climbSlowestAt?.toFixed(1)}s)`);
		// The widening is the shot's own pull-back, so it is asserted where the shot lands on a
		// frame wider than its orbit. A reader who chose an area mid-flight names a closer frame
		// instead: then the ground still has to keep travelling (above), but the lens direction
		// belongs to the reader's choice.
		const before = interpolate(endS - 3);
		const landedWide = Boolean(before) && result.camera.zoom < before.z - 0.1;
		assert.ok(widening || !landedWide, `the view widens through every half second of the climb-out (${widenedWindows} of ${climbWindows})`);
		assert.ok(!landedWide || interpolate(endS - 4.8).z - result.camera.zoom >= 0.5, "and it is a real widening, not a step");
	}
	console.log(
		JSON.stringify({
			scenario,
			camera: result.camera,
			shotMs: end - start,
			flyingSamples: flying.length,
			samplesWithPins: flying.filter((s) => s.pins > 0).length,
			idleRenders: result.idleRenders,
			glide: { windows: glideWindows, skipped: glideSkipped, leastGround: Math.round(glideLeast), pitchAt44: early ? Number(early.pitch.toFixed(1)) : null },
			climb: {
				travel: Math.round(climbTravel),
				slowest: Math.round(climbSlowest),
				widening,
				landedWide: Boolean(interpolate(endS - 3)) && result.camera.zoom < interpolate(endS - 3).z - 0.1,
			},
			zoomPeak: Number(zoomLeast.toFixed(2)),
			action,
			video: `${out}/${scenario}.webm`,
		}),
	);
} finally {
	await browser.close();
}

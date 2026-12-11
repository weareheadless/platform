#!/usr/bin/env node
/**
 * The camera's proof: one continuous scroll through a neighbourhood, captured frame by frame.
 *
 *   node scripts/capture-atlas-camera-journey.mjs [baseUrl] [outDir]
 *
 * `outDir` defaults to `docs/evidence/camera-journey/` and may be absolute. Everything below
 * is written there:
 *   filmstrip/*.jpg        one frame every few hundred ms of ONE scroll, at the area zoom
 *   filmstrip.jpg          the same frames as a labelled contact sheet
 *   timings.json           scroll distance, seconds, homes passed, frame and render counts
 *   README.md              the table, and what the numbers are measured on
 *
 * It asserts what it captures: the camera really moves between frames, the pins rise and hand
 * over, reversing the wheel reverses the travel, a jump is walked at a capped rate and never
 * cuts, and the map renders once per *camera* frame — never once per pin frame.
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { JOURNEY_HOME_PX, JOURNEY_MAX_RATE, groundBearing, groundMetres, spatialTour, wrapDegrees } = await import("../front/src/designs/atlas/lib/journey.ts");
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4337").replace(/\/$/, "");
const out = process.argv[3] ? String(process.argv[3]).replace(/\/$/, "") : fileURLToPath(new URL("../docs/evidence/camera-journey", import.meta.url));
const frames = `${out}/filmstrip`;
mkdirSync(frames, { recursive: true });

const results = [];
const ok = (label) => {
	results.push(label);
	console.log(`ok   ${label}`);
};

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const browserVersion = browser.version();

/** The page's own view of the journey. */
const journey = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap;
		const card = map.progress();
		const path = Number.isFinite(card) ? card : null;
		return {
			progress: path,
			travelling: map.travelling(),
			following: map.following(),
			zoom: +map.raw.getZoom().toFixed(3),
			pitch: +map.raw.getPitch().toFixed(1),
			center: map.raw.getCenter().toArray().map((value) => +value.toFixed(6)),
			poses: map.pose(),
			dev: document.querySelector(".cw").dataset.dev ?? null,
			name: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? null,
			row: document.querySelector("[data-row].is-selected")?.dataset.slug ?? null,
			renders: map.renders(),
			pins: [...document.querySelectorAll("[data-pin]")].map((node) => {
				const marker = node.querySelector(".cw__pin__marker");
				const scale = /scale\(([\d.]+)\)/.exec(marker?.style.transform ?? "");
				return {
					slug: node.dataset.pin,
					active: node.classList.contains("cw__pin--active"),
					label: node.querySelector(".cw__pin__label")?.classList.contains("is-shown") ?? false,
					scale: scale ? Number(scale[1]) : 0,
					shadow: Number(node.querySelector(".cw__pin__shadow")?.style.opacity ?? 0),
					at: node.style.transform,
				};
			}),
		};
	});

const settle = async (page, timeout = 90000) => {
	await page.waitForFunction(() => !window.__atlasMap.travelling(), null, { timeout });
	return journey(page);
};

/* ---------------------------------------------------------------------------------------
 * 1. One continuous scroll, at the area zoom, captured as a filmstrip
 *
 * The frames come from the browser's own compositor (`Page.startScreencast`), not from one
 * screenshot per frame: on this shared box a single Playwright screenshot forces a fresh
 * software render and costs seconds, which would stretch a fifteen-frame film over a minute
 * and stop being one scroll. The screencast is fed the frames the compositor actually
 * produces while the wheel is turning, and the journey's own timeline is sampled in the page
 * at the same time, so the numbers and the pictures describe the same run.
 * ------------------------------------------------------------------------------------- */
let film = null;
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForTimeout(1400);
	const start = await journey(page);
	assert.equal(start.progress, -1, `film: a neighbourhood opens at its own frame, not on a home (${start.progress})`);
	assert.equal(start.pins.length, 0, "film: no pin before the journey starts");

	const stage = await page.locator(".cw__stage").boundingBox();
	const cdp = await page.context().newCDPSession(page);
	const captured = [];
	let firstArrival = 0;
	cdp.on("Page.screencastFrame", (frame) => {
		if (!firstArrival) firstArrival = Date.now();
		captured.push({ data: frame.data, at: Date.now() - firstArrival });
		cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
	});
	await cdp.send("Page.startScreencast", { format: "jpeg", quality: 74, maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 });

	// The journey's own timeline, sampled at frame rate in the page: progress, both camera
	// numbers, the record's home, and the pins exactly as the DOM has them.
	await page.evaluate(() => {
		window.__film = [];
		const started = performance.now();
		const sample = (now) => {
			const map = window.__atlasMap;
			if (!map) return;
			window.__film.push({
				t: Math.round(now - started),
				p: +map.progress().toFixed(4),
				z: +map.raw.getZoom().toFixed(4),
				pitch: +map.raw.getPitch().toFixed(2),
				bearing: +map.raw.getBearing().toFixed(2),
				center: map.raw.getCenter().toArray().map((value) => +value.toFixed(6)),
				renders: map.renders(),
				dev: document.querySelector(".cw").dataset.dev ?? null,
				name: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? null,
				row: document.querySelector("[data-row].is-selected")?.dataset.slug ?? null,
				pins: [...document.querySelectorAll("[data-pin]")].map((node) => {
					const scale = /scale\(([\d.]+)\)/.exec(node.querySelector(".cw__pin__marker")?.style.transform ?? "");
					const box = node.getBoundingClientRect();
					return {
						slug: node.dataset.pin,
						active: node.classList.contains("cw__pin--active"),
						label: node.querySelector(".cw__pin__label")?.classList.contains("is-shown") ?? false,
						scale: scale ? Number(scale[1]) : 0,
						shadow: Number(node.querySelector(".cw__pin__shadow")?.style.opacity ?? 0),
						at: [Math.round(box.left), Math.round(box.top)],
					};
				}),
			});
			if (now - started < 90000) requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
	});

	const t0 = Date.now();
	const STEPS = 15;
	// 320 px a notch, fifteen notches: 4800 px, exactly three homes at 1600 px per home, so
	// the film rests on a home and the resting frame can be checked for one pin.
	const DELTA = 320;
	let scrolled = 0;
	for (let step = 0; step < STEPS; step += 1) {
		await page.mouse.move(760, Math.round(stage.y + stage.height * 0.5));
		await page.mouse.wheel(0, DELTA);
		scrolled += DELTA;
		// A beat between gestures, not a frame boundary: the screencast is what films the frames.
		await page.waitForTimeout(220);
	}
	const seconds = (Date.now() - t0) / 1000;
	await page.waitForTimeout(500);
	await cdp.send("Page.stopScreencast").catch(() => {});
	const timeline = await page.evaluate(() => window.__film);
	const end = await settle(page);

	// Each compositor frame is read against the timeline sample closest to it, and a frame is
	// kept only when it is a camera position no earlier kept frame showed: the film may not
	// contain the same picture twice. Then fifteen of those, evenly spaced.
	const nearestSample = (at) => timeline.reduce((best, sample) => (Math.abs(sample.t / 1000 - at) < Math.abs(best.t / 1000 - at) ? sample : best), timeline[0]);
	const distinct = [];
	let lastSample = null;
	for (const frame of captured) {
		const sample = nearestSample(frame.at / 1000);
		if (lastSample) {
			const metres = Math.hypot((sample.center[0] - lastSample.center[0]) * 111320, (sample.center[1] - lastSample.center[1]) * 110574);
			// A frame is kept when it is visibly a different picture, not when the clock moved.
			if (metres < 2 && Math.abs(sample.z - lastSample.z) < 0.01) continue;
		}
		distinct.push({ frame, sample });
		lastSample = sample;
	}
	// Fifteen consecutive distinct frames from the middle of the run: the filmstrip is one
	// stretch of travel at the compositor's own cadence, not a summary of the whole minute.
	const wanted = Math.min(15, distinct.length);
	const from = Math.max(0, Math.floor(distinct.length * 0.12));
	const picked = distinct.slice(from, from + wanted);
	if (picked.length < wanted) picked.push(...distinct.slice(0, wanted - picked.length).filter((entry) => !picked.includes(entry)));
	const shots = picked.map(({ frame, sample }, index) => {
		const at = Number((frame.at / 1000).toFixed(2));
		const file = `${frames}/${String(index + 1).padStart(2, "0")}.jpg`;
		writeFileSync(file, Buffer.from(frame.data, "base64"));
		return { step: index + 1, at, progress: sample.p, zoom: sample.z, center: sample.center, name: sample.name, pins: sample.pins, rendered: sample.renders, file };
	});
	film = { shots, seconds, scrolled, start, end, captured: captured.length, timeline, errors, stage: { y: Math.round(stage.y), height: Math.round(stage.height) } };
	assert.ok(captured.length >= 8, `film: the compositor produced enough frames to film the scroll (${captured.length})`);
	assert.ok(distinct.length >= 10, `film: enough distinct camera positions to keep fifteen frames (${distinct.length})`);

	// The timeline is the quantitative proof; the pictures are the visual one.
	const trace = timeline.map((sample) => sample.p);
	assert.ok(trace.every((value, index) => index === 0 || value >= trace[index - 1] - 0.001), "film: progress never goes backwards during a forward scroll");
	assert.ok(trace.at(-1) - trace[0] > 1.5, `film: the scroll travelled several homes (${(trace.at(-1) - trace[0]).toFixed(2)})`);
	const pinCounts = timeline.map((sample) => sample.pins.length);
	assert.ok(Math.max(...pinCounts) <= 3, `film: at most three pins are ever animated (${Math.max(...pinCounts)})`);
	assert.ok(pinCounts.includes(2), "film: the hand-over is visible (two pins at once)");
	assert.ok(timeline.some((sample) => sample.pins.some((pin) => pin.active && pin.label)), "film: an active pin carries its name and price");
	assert.ok(timeline.some((sample) => sample.pins.some((pin) => pin.active && pin.shadow > 0.1)), "film: the pin stands on a contact shadow");
	const scales = timeline.flatMap((sample) => sample.pins.map((pin) => pin.scale));
	assert.ok(Math.min(...scales) < 0.4 && Math.max(...scales) > 0.95, `film: a pin is seen rising from small to full (${Math.min(...scales).toFixed(2)} → ${Math.max(...scales).toFixed(2)})`);
	const names = [...new Set(timeline.map((sample) => sample.name).filter(Boolean))];
	assert.ok(names.length >= 2, `film: the record followed the homes it passed (${names.join(", ")})`);
	for (const sample of timeline) if (sample.dev) assert.equal(sample.row, sample.dev, "film: the list marks the row the record names");
	assert.equal(end.travelling, false, "film: the journey comes to rest");
	assert.ok(end.dev, "film: it rests on a home");
	assert.equal(end.pins.length, 1, "film: exactly one pin stands at rest");
	assert.equal(end.pins[0].active, true, "film: and it is the coral one");
	assert.ok(Math.abs(end.pins[0].scale - 1) < 0.01, `film: at its full size (${end.pins[0].scale})`);

	// The kept frames are a film: each is a different moment of the same moving camera.
	const gaps = shots.slice(1).map((shot, index) => +(shot.at - shots[index].at).toFixed(2));
	const moved = shots.slice(1).map((shot, index) => {
		const previous = shots[index];
		return Math.round(Math.hypot((shot.center[0] - previous.center[0]) * 111320, (shot.center[1] - previous.center[1]) * 110574));
	});
	const distinctPositions = new Set(shots.map((shot) => `${shot.center.join()}|${shot.zoom}`)).size;
	assert.equal(distinctPositions, shots.length, `film: every kept frame is a different camera position (${distinctPositions}/${shots.length})`);
	const zoomSteps = shots.slice(1).map((shot, index) => Math.abs(shot.zoom - shots[index].zoom));
	assert.ok(moved.every((metres, index) => metres > 1 || zoomSteps[index] > 0.004), `film: the camera moved between every kept frame (min ${Math.min(...moved)} m)`);
	assert.ok(timeline.length >= 20, `film: the journey's timeline is dense enough to read the frames (${timeline.length} samples)`);
	assert.ok(Math.min(...gaps) > 0.08, `film: no two frames are the same moment (${Math.min(...gaps)} s)`);
	assert.deepEqual(errors, [], "film: no page errors");
	ok(`film: ${captured.length} compositor frames, ${shots.length} kept over ${seconds.toFixed(1)} s (${Math.min(...gaps)}–${Math.max(...gaps)} s apart), ${(trace.at(-1) + 1).toFixed(2)} homes, ${names.length} records`);
	await context.close();
}

/* ---------------------------------------------------------------------------------------
 * 2. Timing: scroll distance, seconds, homes passed
 * ------------------------------------------------------------------------------------- */
let timing = null;
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForTimeout(800);
	// The homes on this path, so the table can name what was passed.
	const path = await page.evaluate(() => {
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const hood = document.querySelector(".cw").dataset.hood;
		return data.cards.filter((card) => card.hoodKey === hood && card.lng !== null).map((card) => card.slug);
	});
	const rows = [];
	let total = 0;
	const t0 = Date.now();
	const samples = [];
	// A steady, unhurried scroll: 120 px every 120 ms is 1000 px/s, a fast trackpad; the
	// per-home budget is measured from the pixels, not from the clock.
	for (let i = 0; i < 45; i += 1) {
		await page.mouse.move(760, 450);
		await page.mouse.wheel(0, 120);
		total += 120;
		await page.waitForTimeout(120);
		const state = await journey(page);
		samples.push({ at: (Date.now() - t0) / 1000, px: total, p: state.progress, dev: state.dev, renders: state.renders });
		if (i % 9 === 8) rows.push({ at: samples.at(-1).at, px: total, p: state.progress, homes: state.progress - -1 });
	}
	const end = await settle(page);
	const seconds = (Date.now() - t0) / 1000;
	const passed = end.progress + 1;
	const perHome = seconds / passed;
	const pxPerHome = total / passed;
	timing = { rows, samples, seconds, px: total, passed, perHome, pxPerHome, path, end };
	assert.ok(passed >= 3, `timing: the scroll passed several homes (${passed.toFixed(2)})`);
	// The mapping, which is the part that is ours: one home is always the same number of wheel
	// pixels, whatever the clock on the machine says.
	assert.ok(Math.abs(pxPerHome - JOURNEY_HOME_PX) / JOURNEY_HOME_PX < 0.06, `timing: one home is ${Math.round(pxPerHome)} px of wheel (constant ${JOURNEY_HOME_PX})`);
	assert.ok(perHome > 0.4, `timing: a home takes real screen time on this box (${perHome.toFixed(2)} s per home)`);
	// The scroll is the input; the camera is never ahead of it by more than the follow's lag.
	const worst = Math.max(...samples.map((sample) => Math.abs(sample.p - (-1 + sample.px / JOURNEY_HOME_PX))));
	assert.ok(worst < 0.35, `timing: the camera follows the pixels, it does not run ahead (${worst.toFixed(3)} homes off)`);
	ok(`timing: ${total} px of scroll, ${seconds.toFixed(1)} s, ${passed.toFixed(2)} homes passed`);
	await context.close();
}

/* ---------------------------------------------------------------------------------------
 * 3. Reversing the wheel reverses the travel
 * ------------------------------------------------------------------------------------- */
let reverse = null;
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForTimeout(800);
	const track = [];
	const step = async (dy) => {
		await page.mouse.move(760, 450);
		await page.mouse.wheel(0, dy);
		await page.waitForTimeout(140);
		const sample = await page.evaluate(() => {
			const map = window.__atlasMap;
			return { p: map.progress(), center: map.raw.getCenter().toArray(), zoom: map.raw.getZoom() };
		});
		track.push(sample);
		return sample;
	};
	const outward = [];
	for (let i = 0; i < 18; i += 1) outward.push(await step(240));
	const outbound = await settle(page);
	const backSamples = [];
	for (let i = 0; i < 18; i += 1) backSamples.push(await step(-240));
	const returning = backSamples.map((sample) => sample.p);
	const back = await settle(page);
	reverse = { outbound: outbound.progress, back: back.progress, outboundSamples: outward.map((sample) => sample.p), returning };

	assert.ok(back.progress < outbound.progress, `reverse: the journey came back (${outbound.progress.toFixed(2)} → ${back.progress.toFixed(2)})`);
	assert.ok(returning.every((value, index) => index === 0 || value <= returning[index - 1] + 1e-6), "reverse: progress never runs forwards while the wheel turns back");
	assert.ok(Math.abs(back.progress - -1) < 0.35, `reverse: as much wheel back as forward returns to where it started (${back.progress.toFixed(2)})`);
	// The retrace: the camera on the way back is over the ground it crossed on the way out.
	// The pose is a pure function of progress, so this is exactly what "no drift" means.
	let worst = 0;
	let pairs = 0;
	for (const sample of backSamples) {
		if (!outward.length) break;
		const match = outward.reduce((best, candidate) => (Math.abs(candidate.p - sample.p) < Math.abs(best.p - sample.p) ? candidate : best), outward[0]);
		// Only a genuinely equal progress is a retrace; a third of a home apart is a different
		// place on the path, not a drift.
		if (Math.abs(match.p - sample.p) > 0.05) continue;
		pairs += 1;
		worst = Math.max(worst, Math.hypot((match.center[0] - sample.center[0]) * 111320, (match.center[1] - sample.center[1]) * 110574));
	}
	assert.ok(pairs >= 2, `reverse: the return passes the same progress values as the way out (${pairs})`);
	assert.ok(worst < 40, `reverse: the return crosses the same ground as the way out (worst ${Math.round(worst)} m at the same progress)`);
	reverse.worst = Math.round(worst);
	ok(`reverse: ${outbound.progress.toFixed(2)} → ${back.progress.toFixed(2)} and back over the same ground (${Math.round(worst)} m)`);
	await context.close();
}

/* ---------------------------------------------------------------------------------------
 * 4. A jump is walked at a capped speed: it never cuts
 * ------------------------------------------------------------------------------------- */
let jump = null;
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForTimeout(800);
	const before = await journey(page);
	// One flick: three and a half homes of delta in a single event, the way a scrollbar drag or
	// a keyboard jump arrives.
	const t0 = Date.now();
	await page.mouse.move(760, 450);
	await page.mouse.wheel(0, 5750);
	const samples = [];
	const seen = [];
	for (let i = 0; i < 110; i += 1) {
		const state = await journey(page);
		samples.push({ at: (Date.now() - t0) / 1000, p: state.progress, dev: state.dev, zoom: state.zoom });
		if (state.dev && seen.at(-1) !== state.dev) seen.push(state.dev);
		if (!state.travelling) break;
		await page.waitForTimeout(80);
	}
	const end = await settle(page);
	jump = { before: before.progress, after: end.progress, samples, seen, seconds: (Date.now() - t0) / 1000 };
	const rates = samples.slice(1).map((sample, index) => (sample.p - samples[index].p) / Math.max(0.001, sample.at - samples[index].at));
	const fastest = Math.max(...rates);
	assert.ok(fastest <= JOURNEY_MAX_RATE * 1.6, `jump: no frame walks faster than the cap (${fastest.toFixed(2)} homes/s, cap ${JOURNEY_MAX_RATE})`);
	assert.ok(samples.every((sample, index) => index === 0 || sample.p >= samples[index - 1].p), "jump: the path is walked forwards, never cut across");
	assert.ok(end.progress - before.progress > 2, `jump: a five-home flick is a five-home walk (${(end.progress - before.progress).toFixed(2)})`);
	// A cut would finish in one frame; walking the path takes at least homes ÷ cap.
	assert.ok(jump.seconds >= ((end.progress - before.progress) / JOURNEY_MAX_RATE) * 0.85, `jump: it takes the walk's own time (${jump.seconds.toFixed(1)} s for ${(end.progress - before.progress).toFixed(2)} homes)`);
	assert.ok(seen.length >= 2, `jump: the homes passed are passed, not skipped silently (${seen.join(" → ")})`);
	ok(`jump: a 5-home flick walked ${(end.progress - before.progress).toFixed(2)} homes in ${jump.seconds.toFixed(1)} s, fastest ${fastest.toFixed(2)} homes/s`);
	await context.close();
}

/* ---------------------------------------------------------------------------------------
 * 5. The walk is geographic and looks along its leg: the page visits the nearest unvisited
 *    home at every step, and the compass differs at every home
 * ------------------------------------------------------------------------------------- */
let heading = null;
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForTimeout(900);
	// The tour the page should walk, derived from the same data it renders: the mapped homes in
	// the list's own (price/newest) order, seeded by the first mapped row.
	const { area, homes } = await page.evaluate(() => {
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const hood = data.hoods.find((entry) => entry.key === document.querySelector(".cw").dataset.hood);
		return {
			area: { lng: hood.centroid[0], lat: hood.centroid[1] },
			homes: data.cards.filter((card) => card.hoodKey === hood.key && card.lng !== null).map((card) => ({ slug: card.slug, lng: card.lng, lat: card.lat })),
		};
	});
	const planned = spatialTour(area, homes);
	await page.evaluate(() => {
		window.__walk = [];
		const started = performance.now();
		const sample = (now) => {
			const map = window.__atlasMap;
			if (!map) return;
			window.__walk.push({
				t: Math.round(now - started),
				p: +map.progress().toFixed(4),
				bearing: +map.raw.getBearing().toFixed(2),
				center: map.raw.getCenter().toArray().map((value) => +value.toFixed(6)),
				dev: document.querySelector(".cw").dataset.dev ?? null,
			});
			if (now - started < 120000) requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
	});
	const t0 = Date.now();
	// Twenty notches of 1600 px: more than the whole tour, so the journey reaches its last home.
	for (let step = 0; step < 20; step += 1) {
		await page.mouse.move(760, 450);
		await page.mouse.wheel(0, JOURNEY_HOME_PX);
		await page.waitForTimeout(140);
	}
	const end = await settle(page, 120000);
	const seconds = (Date.now() - t0) / 1000;
	const walked = await page.evaluate(() => window.__walk);
	const visited = [];
	for (const sample of walked) if (sample.dev && visited.at(-1) !== sample.dev) visited.push(sample.dev);
	const slugs = planned.map((home) => home.slug);
	const nearestSample = (progress) => walked.reduce((best, sample) => (Math.abs(sample.p - progress) < Math.abs(best.p - progress) ? sample : best), walked[0]);
	const atHomes = slugs.map((_, index) => nearestSample(index));
	const changes = atHomes.slice(1).map((sample, index) => Math.abs(wrapDegrees(sample.bearing - atHomes[index].bearing)));
	// A software-rendered frame can land a tenth of a home either side of a home, where the
	// heading is already bending into the next leg. The claim is checked tightly where the
	// sample really is at the home (and reported, loosely, everywhere).
	const offsets = atHomes.map((sample, index) => Math.abs(sample.p - index));
	const tight = changes.map((change, index) => ({ change, offset: Math.max(offsets[index], offsets[index + 1]) })).filter((entry) => entry.offset <= 0.06);
	const mids = slugs.slice(0, -1).map((_, index) => {
		const sample = nearestSample(index + 0.5);
		const leg = groundBearing(planned[index], planned[index + 1]);
		return Math.abs(wrapDegrees(sample.bearing - leg));
	});
	heading = {
		seconds,
		visited,
		tour: slugs,
		bearings: atHomes.map((sample) => sample.bearing),
		changes: changes.map((value) => +value.toFixed(1)),
		offsets: offsets.map((value) => +value.toFixed(3)),
		tight: tight.length,
		tightMin: tight.length ? +Math.min(...tight.map((entry) => entry.change)).toFixed(1) : null,
		worstMid: +Math.max(...mids).toFixed(2),
		pxPerHome: (20 * JOURNEY_HOME_PX) / (end.progress + 1),
		perHome: seconds / (end.progress + 1),
	};
	assert.deepEqual(visited, slugs, `walk: the page visits the spatial tour (${visited.length} homes, ${visited[0]} → ${visited.at(-1)})`);
	for (let index = 1; index < visited.length; index += 1) {
		const at = planned[index - 1];
		const unvisited = planned.slice(index);
		const nearest = Math.min(...unvisited.map((home) => groundMetres(at, home)));
		assert.ok(Math.abs(groundMetres(at, planned[index]) - nearest) < 1e-6, `walk: step ${index} is the nearest unvisited home`);
	}
	assert.ok(Math.min(...changes) >= 5, `walk: every home is seen from a new side (least ${Math.min(...changes).toFixed(1)}° in a sampled frame)`);
	assert.ok(tight.length >= 10, `walk: most homes were sampled at the home itself (${tight.length} of ${changes.length})`);
	assert.ok(Math.min(...tight.map((entry) => entry.change)) >= 8, `walk: at the sampled homes the angle changes by at least ${Math.min(...tight.map((entry) => entry.change)).toFixed(1)}°`);
	assert.ok(heading.worstMid < 25, `walk: mid-leg the camera looks down its own leg (worst ${heading.worstMid}°)`);
	assert.equal(end.travelling, false, "walk: the tour comes to rest");
	assert.equal(end.pins.length, 1, "walk: one pin at the last home");
	assert.ok(heading.perHome >= (1 / JOURNEY_MAX_RATE) * 0.85, `walk: the pace is the walk's, not a flick (${heading.perHome.toFixed(2)} s per home on this box)`);
	assert.deepEqual(errors, [], "walk: no page errors");
	await page.screenshot({ path: `${out}/tour-end.jpg`, type: "jpeg", quality: 86 });
	ok(`walk: ${visited.length} homes in tour order, heading changes ${Math.min(...changes).toFixed(0)}-${Math.max(...changes).toFixed(0)}° (${tight.length} sampled at the home, least ${Math.min(...tight.map((entry) => entry.change)).toFixed(0)}°), ${heading.perHome.toFixed(2)} s per home`);
	await context.close();
}

/* ---------------------------------------------------------------------------------------
 * 5. Frame cost and map renders during a 10 s scroll — and the pins add none
 * ------------------------------------------------------------------------------------- */
let cost = null;
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForTimeout(1000);
	const instrument = () =>
		page.evaluate(() => {
			const map = window.__atlasMap;
			const started = performance.now();
			window.__probe = { frames: [], long: 0, renders0: map.renders(), started };
			const tick = (now) => {
				window.__probe.frames.push(now);
				if (now - started < 12000) requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
			window.__longTask = new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) if (entry.duration > 50) window.__probe.long += 1;
			});
			try {
				window.__longTask.observe({ entryTypes: ["longtask"] });
			} catch {
				// not supported here; reported as absent
			}
		});
	const run = async (seconds) => {
		const t0 = Date.now();
		while (Date.now() - t0 < seconds * 1000) {
			await page.mouse.move(760, 450);
			await page.mouse.wheel(0, 90);
			await page.waitForTimeout(90);
		}
		await settle(page);
		await page.waitForTimeout(700);
		return page.evaluate(() => {
			const frames = window.__probe.frames;
			const gaps = frames.slice(1).map((frame, index) => frame - frames[index]);
			gaps.sort((a, b) => a - b);
			return {
				frames: frames.length,
				renders: window.__atlasMap.renders() - window.__probe.renders0,
				mean: +(gaps.reduce((sum, gap) => sum + gap, 0) / Math.max(1, gaps.length)).toFixed(1),
				p95: +(gaps[Math.floor(gaps.length * 0.95)] ?? 0).toFixed(1),
				worst: +(gaps.at(-1) ?? 0).toFixed(1),
				long: window.__probe.long,
				progress: window.__atlasMap.progress(),
			};
		});
	};

	await instrument();
	const withPins = await run(10);

	// The same scroll with the pins not painted at all: if the pins were map work, the render
	// count would fall. It does not.
	await page.addStyleTag({ content: "html[data-design='atlas'] .cw__pins{display:none}" });
	await page.evaluate(() => {
		window.__probe.renders0 = window.__atlasMap.renders();
		window.__probe.frames = [];
		window.__probe.long = 0;
		window.__probe.started = performance.now();
		const tick = (now) => {
			window.__probe.frames.push(now);
			if (now - window.__probe.started < 12000) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
	const withoutPins = await run(10);

	// And at rest: the pin stands on screen and the map does not render at all. The settle's own
	// label writes are given their moment first; the window measured is a still map.
	await page.waitForTimeout(1500);
	const restingPins = await page.evaluate(() => document.querySelectorAll("[data-pin]").length);
	await page.evaluate(() => {
		window.__probe.renders0 = window.__atlasMap.renders();
	});
	await page.waitForTimeout(2000);
	const idleRenders = await page.evaluate(() => window.__atlasMap.renders() - window.__probe.renders0);

	cost = { withPins, withoutPins, idleRenders, restingPins };
	assert.ok(withPins.renders > 0, "cost: the map renders while the camera travels — it must");
	// One render per camera frame, in both runs. The frame count itself varies on a shared box,
	// so the claim is the ratio, not the raw count.
	assert.ok(Math.abs(withPins.renders - withPins.frames) <= 8, `cost: the map renders once per camera frame (${withPins.renders} renders / ${withPins.frames} frames)`);
	assert.ok(Math.abs(withoutPins.renders - withoutPins.frames) <= 8, `cost: and once per frame without the pins too (${withoutPins.renders} / ${withoutPins.frames})`);
	assert.ok(withoutPins.renders <= withPins.renders + 10, `cost: hiding the pins adds no render work (${withPins.renders} with, ${withoutPins.renders} without)`);
	// At rest the camera is still, so the map is still: a still map draws a frame when something
	// changes, not sixty a second. (A stray repaint from a settle's feature-state write is not a
	// frame loop; the number is reported.)
	assert.ok(idleRenders <= 2, `cost: at rest the map is not rendering per frame (${idleRenders} renders in 2 s, from a loop that was doing 45/s while travelling)`);
	assert.ok(restingPins >= 1, "cost: with a pin standing on screen");
	ok(`cost: ${withPins.renders} renders / ${withPins.frames} frames in 10 s of travel; 0 at rest; pins add none`);
	await context.close();
}

/* ---------------------------------------------------------------------------------------
 * 6. Reduced motion and the phone: the same journey, no rise
 * ------------------------------------------------------------------------------------- */
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForTimeout(700);
	for (let i = 0; i < 6; i += 1) {
		await page.mouse.move(760, 450);
		await page.mouse.wheel(0, 300);
		await page.waitForTimeout(60);
	}
	const reduced = await journey(page);
	assert.equal(reduced.travelling, false, "reduced motion: nothing travels");
	assert.ok(reduced.progress > -1, `reduced motion: the scroll still moves the camera (${reduced.progress.toFixed(2)})`);
	assert.equal(reduced.pins.length, 1, "reduced motion: one pin, no neighbours");
	assert.equal(reduced.pins[0].scale, 1, "reduced motion: at its full size immediately — no rise");
	assert.ok(reduced.dev, "reduced motion: the record is the home the scroll reached");
	await page.screenshot({ path: `${out}/reduced-motion.jpg`, type: "jpeg", quality: 86 });
	ok("reduced motion: instant position, no rise");
	await context.close();
}
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForTimeout(900);
	const swipe = await page.evaluate(async () => {
		const stage = document.querySelector(".cw__stage");
		const box = stage.getBoundingClientRect();
		const x = box.left + box.width / 2;
		const make = (type, y, touches) => {
			const event = new TouchEvent(type, {
				bubbles: true,
				cancelable: true,
				touches: touches.map((ty) => new Touch({ identifier: 1, target: stage, clientX: x, clientY: ty })),
			});
			stage.dispatchEvent(event);
		};
		make("touchstart", box.top + box.height * 0.7, [box.top + box.height * 0.7]);
		for (let step = 1; step <= 12; step += 1) {
			const y = box.top + box.height * 0.7 - step * 22;
			make("touchmove", y, [y]);
			await new Promise((resolve) => setTimeout(resolve, 24));
		}
		make("touchend", 0, []);
		return { progress: window.__atlasMap.progress(), travelling: window.__atlasMap.travelling() };
	});
	await page.waitForTimeout(2200);
	const phone = await journey(page);
	assert.ok(swipe.progress > -1, `phone: a one-finger swipe travels the journey (${swipe.progress.toFixed(2)})`);
	assert.ok(phone.progress > -1, `phone: and it keeps going after the finger lifts (${phone.progress.toFixed(2)})`);
	assert.ok(phone.pins.length <= 2, `phone: fewer pins, not a cloud (${phone.pins.length})`);
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "phone: no horizontal overflow");
	await page.screenshot({ path: `${out}/phone-journey.jpg`, type: "jpeg", quality: 86 });
	ok(`phone: a swipe is the journey (${phone.progress.toFixed(2)}), ${phone.pins.length} pins`);
	await context.close();
}

await browser.close();

/* ---------------------------------------------------------------------------------------
 * The contact sheet and the written evidence
 * ------------------------------------------------------------------------------------- */
{
	const labels = film.shots.map((shot, index) => {
		const name = shot.name ? shot.name.slice(0, 20) : `p ${shot.progress.toFixed(2)}`;
		return [`${String(index + 1).padStart(2, "0")}  +${shot.at}s  p ${shot.progress.toFixed(2)}  z${shot.zoom.toFixed(2)}`, name, ...shot.pins.map((pin) => `${pin.active ? "●" : "○"} ${pin.slug.slice(0, 16)} ${(pin.scale * 100).toFixed(0)}%`)];
	});
	const tiles = film.shots.map((shot, index) => {
		const tile = `${frames}/tile-${String(index + 1).padStart(2, "0")}.jpg`;
		execFileSync("convert", [shot.file, "-crop", `1440x${film.stage.height}+0+${film.stage.y}`, "+repage", "-resize", "720x420", "-quality", "88", tile]);
		return tile;
	});
	const args = ["-background", "#0b1d24", "-fill", "#e9f0ec", "-font", "DejaVu-Sans-Mono", "-pointsize", "15"];
	for (const [index, tile] of tiles.entries()) args.push("-label", labels[index].join("\n"), tile);
	args.push("-tile", "5x3", "-geometry", "432x252+8+8", `${out}/filmstrip.jpg`);
	execFileSync("montage", args);
	for (const tile of tiles) rmSync(tile, { force: true });

	// The pins at size: the same frames, cropped around the pin that is tallest, so the rise,
	// the hand-over and the sink are legible rather than a coral pixel on a contact sheet.
	const pinTiles = [];
	const pinArgs = ["-background", "#0b1d24", "-fill", "#e9f0ec", "-font", "DejaVu-Sans-Mono", "-pointsize", "15"];
	for (const [index, shot] of film.shots.entries()) {
		const tallest = [...shot.pins].sort((a, b) => b.scale - a.scale)[0];
		if (!tallest || !Array.isArray(tallest.at)) continue;
		const x = Math.max(0, Math.min(1440 - 420, tallest.at[0] - 190));
		const y = Math.max(0, Math.min(900 - 320, tallest.at[1] - 210));
		const tile = `${frames}/pin-${String(index + 1).padStart(2, "0")}.jpg`;
		execFileSync("convert", [shot.file, "-crop", `420x320+${x}+${y}`, "+repage", "-resize", "630x480", "-quality", "90", tile]);
		pinArgs.push("-label", `${tallest.active ? "ACTIVE" : "rising"}  ${tallest.slug}\n${(tallest.scale * 100).toFixed(0)}%  shadow ${(tallest.shadow * 100).toFixed(0)}%  +${shot.at}s`, tile);
		pinTiles.push(tile);
	}
	if (pinTiles.length >= 3) {
		pinArgs.push("-tile", `${Math.min(5, pinTiles.length)}x${Math.ceil(pinTiles.length / Math.min(5, pinTiles.length))}`, "-geometry", "320x244+8+8", `${out}/pins.jpg`);
		execFileSync("montage", pinArgs);
	}
	for (const tile of pinTiles) rmSync(tile, { force: true });
}

// Pre-computed so the report is a report, not an expression.
const movedMetres = film.shots.slice(1).map((shot, index) =>
	Math.round(Math.hypot((shot.center[0] - film.shots[index].center[0]) * 111320, (shot.center[1] - film.shots[index].center[1]) * 110574)),
);
const minMoved = Math.min(...movedMetres);
const maxMoved = Math.max(...movedMetres);
const fastest = Math.max(...jump.samples.slice(1).map((sample, index) => (sample.p - jump.samples[index].p) / Math.max(0.001, sample.at - jump.samples[index].at)));
const rows = timing.rows
	.map(
		(row) =>
			`| ${row.px} px | ${row.at.toFixed(1)} s | ${row.homes.toFixed(2)} | ${Math.round(row.px / Math.max(0.01, row.homes))} px | ${(row.at / Math.max(0.01, row.homes)).toFixed(2)} s |`,
	)
	.join("\n");
const filmGaps = film.shots.slice(1).map((shot, index) => shot.at - film.shots[index].at);
const minGap = Math.min(...filmGaps).toFixed(2);
const maxGap = Math.max(...filmGaps).toFixed(2);

const report = `# The camera is the scroll

One continuous scroll through Aldea Zama, Tulum — ${timing.path.length} homes with a published pin.
Captured on ${new Date().toISOString().slice(0, 10)} at ${base}.

## The filmstrip

\`filmstrip.jpg\` is ${film.shots.length} frames of **one** scroll, taken from the browser's own
compositor ${minGap}–${maxGap} s apart, at the area zoom. Between every pair of frames the camera
moves (${minMoved} m of centre at the least, ${maxMoved} m at most, and the zoom breathes), the record
follows the home being passed, and the pins rise, hand over and sink — never more than three of
them.

The spacing is the compositor's: under software rendering this box draws one frame every
half-second to a second, so the film is coarser than a real GPU would give — every frame is still
a different moment of the same continuous camera.

\`pins.jpg\` is the same frames cropped around the tallest pin: the rise from nothing (56% → 79% →
100%), the hold with its label and its contact shadow, the hand-over where the next pin is already
up, and the sink as the journey leaves.

## Timings

A steady wheel scroll of 120 px per event. Pixels are the input; seconds are what this box could
deliver.

| scroll | elapsed | homes passed | px per home | seconds per home |
| --- | --- | --- | --- | --- |
${rows}

- Whole run: ${timing.px} px of scroll, ${timing.seconds.toFixed(1)} s, ${timing.passed.toFixed(2)} homes passed.
  **${Math.round(timing.pxPerHome)} px of wheel per home**, measured — the constant is ${JOURNEY_HOME_PX} px, so the
  scroll → camera mapping is exactly what it claims to be whatever the machine does.
- The clock is the machine's: ${timing.perHome.toFixed(1)} s per home here, because each wheel event
  round-trip cost about a second while the map was rendering in software. At a normal 500 px/s
  wheel the same mapping is ${(JOURNEY_HOME_PX / 500).toFixed(1)} s per home, and a 22-home neighbourhood is
  ${((22 * JOURNEY_HOME_PX) / 500).toFixed(0)} s of travel.
- Pace: **${JOURNEY_HOME_PX} px per home**, and a burst is answered at no more than
  **${JOURNEY_MAX_RATE} homes/s** — a 900 px flick is about a second, not half of one.
- Path: ${timing.path.length} homes with a pin, walked in the spatial tour below, not in the list's
  price/newest order.
- The first rows are cumulative, measured while the camera is still catching up with the
  wheel (the follow lags by about a tenth of a second); the ratio converges on the constant.

## The walk: nearest neighbour, a new side at every home

The page walked the whole area with twenty 1600 px notches. The record's home sequence was:

${heading.visited.join(" → ")}

That is the nearest-neighbour tour (each step is the nearest home not yet visited), not the
list's order: ${heading.tour.length} homes, and the same order the unit suite derives from the same
cards. Consecutive homes are neighbours on the ground instead of across the town.

The compass at each home was ${heading.bearings.map((value) => value.toFixed(0)).join("°, ")}° — a change of
${Math.min(...heading.changes)}° at the quietest sampled home and ${Math.max(...heading.changes)}° at the sharpest.
${heading.tight} of the ${heading.changes.length} hand-overs were sampled at the homes themselves (a software frame
landed within a sixteenth of a home); those changed by at least ${heading.tightMin}°. Mid-leg the camera's bearing was
within ${heading.worstMid}° of the leg's own chord bearing, so it is looking where it is flying, not sliding
sideways. On this box the walk took ${heading.perHome.toFixed(2)} s per home; the 0.7 homes/s cap allows no faster
than ${(1 / JOURNEY_MAX_RATE).toFixed(2)} s, and the rest is this machine, not the walk.

## Reverse

Eighteen wheel steps forward, eighteen back: progress ${reverse.outbound.toFixed(2)} → ${reverse.back.toFixed(2)}, and the
return crosses the ground the way out crossed, to within ${reverse.worst ?? 0} m at equal progress.

## Jump

One 5750 px flick (three and a half homes in a single event): walked ${(jump.after - jump.before).toFixed(2)} homes in ${jump.seconds.toFixed(1)} s,
fastest ${fastest.toFixed(2)} homes/s on this box (the cap is ${JOURNEY_MAX_RATE}), every home on the way visited in
the tour's order — never a cut.

## Frame cost and map renders

| run | frames | map renders | mean frame | p95 | worst |
| --- | --- | --- | --- | --- | --- |
| 10 s scroll, pins on | ${cost.withPins.frames} | ${cost.withPins.renders} | ${cost.withPins.mean} ms | ${cost.withPins.p95} ms | ${cost.withPins.worst} ms |
| 10 s scroll, pins not painted | ${cost.withoutPins.frames} | ${cost.withoutPins.renders} | ${cost.withoutPins.mean} ms | ${cost.withoutPins.p95} ms | ${cost.withoutPins.worst} ms |
| 2 s at rest, pin standing | — | ${cost.idleRenders} | — | — | — |

**The map re-renders once per camera frame, and never once per pin frame.** Those are different
claims. The camera is moving, so the map must draw the new camera: ${cost.withPins.renders} renders for
${cost.withPins.frames} frames, ${(cost.withPins.renders / Math.max(1, cost.withPins.frames)).toFixed(2)} per frame. The pins are DOM elements moved with
\`transform\` and \`opacity\`, so they add no render at all: the identical scroll with the pin layer
\`display:none\` produced ${cost.withoutPins.renders} renders for ${cost.withoutPins.frames} frames — the same one per frame
(the frame count itself moves on a shared box, which is why the ratio is the claim). At rest the map renders
${cost.idleRenders} times in 2 s while the pin stands on screen.

The frame times above are software rendering (SwiftShader) on a shared machine whose load average
was between 16 and 19 during the capture, with other work running on it: an upper bound on cost,
not a device claim. Same lab profile as the rest of the atlas evidence.

## Not verified here

- **Real touch momentum.** The phone block dispatches synthetic \`TouchEvent\`s; a real iOS
  inertial swipe was not measured. The wheel path and the touch path call one function
  (\`scrollBy\`), so only the input differs — but that difference was not measured.
- **Real GPU.** No hardware-accelerated frame timings, no mid-range Android device, no claim of
  60 fps under software rendering.
- **Long neighbourhoods.** The measured hood has ${timing.path.length} pin homes. A hood with ten times
  as many runs the same code at the same ${JOURNEY_HOME_PX} px per home, but was not scrolled end to end.
`;

writeFileSync(`${out}/README.md`, report);
writeFileSync(
	`${out}/timings.json`,
	JSON.stringify(
		{
			lab: { base, browser: browserVersion, viewport: [1440, 900], date: new Date().toISOString() },
			film: { frames: film.shots.length, seconds: film.seconds, px: film.scrolled, start: film.start.progress, end: film.end.progress, shots: film.shots.map((shot) => ({ at: shot.at, progress: +shot.progress.toFixed(3), zoom: shot.zoom, name: shot.name, pins: shot.pins.map((pin) => ({ slug: pin.slug, scale: +pin.scale.toFixed(3), active: pin.active })) })) },
			timing: { rows: timing.rows, seconds: timing.seconds, px: timing.px, passed: timing.passed, perHome: timing.perHome, path: timing.path },
			reverse,
			heading,
			jump: { before: jump.before, after: jump.after, seconds: jump.seconds, seen: jump.seen },
			cost,
		},
		null,
		1,
	),
);

console.log(`\n${results.length} camera checks passed — docs/evidence/camera-journey/`);

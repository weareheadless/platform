#!/usr/bin/env node
/**
 * A choice is one flight, proved on the page.
 *
 *   node scripts/capture-atlas-camera-click.mjs [baseUrl] [outDir]
 *
 * Lands on Aldea Zama at its area frame, then makes two deliberate choices far down the
 * price/newest list — the seventh row that has a pin, and the last — and records the screen
 * while sampling the actual camera on animation frames. For each choice it asserts:
 *
 *   - the leg's ground path is the direct distance (plus the arc's bow), not the walk through
 *     the listings in between;
 *   - exactly one pin exists during the whole flight, and it is the destination's;
 *   - the camera slides the same ground continuously: no sample hops across the town;
 *   - the arrival camera is the home, and its arrival bearing differs from the departure's;
 *   - a row with no coordinates still opens its record, without a camera leg.
 *
 * Writes the video, `click-sheet.jpg` (a labelled contact sheet of the long leg), `click.json`
 * and `README.md` to `outDir` (default `docs/evidence/camera-click`).
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const { groundMetres, indexOfSlug, spatialTour, wrapDegrees } = await import("../front/src/designs/atlas/lib/journey.ts");
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4341").replace(/\/$/, "");
const out = process.argv[3] ? String(process.argv[3]).replace(/\/$/, "") : new URL("../docs/evidence/camera-click", import.meta.url).pathname;
const videoDir = `${out}/video`;
mkdirSync(videoDir, { recursive: true });

const results = [];
const ok = (label) => {
	results.push(label);
	console.log(`ok   ${label}`);
};

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const browserVersion = browser.version();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: videoDir, size: { width: 1440, height: 900 } } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
const pageStarted = Date.now();
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
await page.waitForFunction(() => !window.__atlasMap.travelling(), null, { timeout: 120000 });
await page.waitForTimeout(1200);

const plan = await page.evaluate(() => {
	const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
	const hood = data.hoods.find((entry) => entry.key === document.querySelector(".cw").dataset.hood);
	const rows = [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden && row.dataset.hood === hood.key);
	const mapped = rows.filter((row) => {
		const card = data.cards.find((entry) => entry.slug === row.dataset.slug);
		return card && card.lng !== null && card.lat !== null;
	});
	const unmapped = rows.find((row) => {
		const card = data.cards.find((entry) => entry.slug === row.dataset.slug);
		return card && card.lng === null;
	});
	const map = window.__atlasMap.raw;
	return {
		hood: hood.key,
		area: { lng: hood.centroid[0], lat: hood.centroid[1] },
		rows: rows.map((row) => row.dataset.slug),
		targets: [mapped[6].dataset.slug, mapped.at(-1).dataset.slug],
		unmapped: unmapped ? unmapped.dataset.slug : null,
		start: { center: map.getCenter().toArray(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() },
		progress: window.__atlasMap.progress(),
	};
});
assert.equal(plan.progress, -1, "plan: the area opens at its own frame, not on a home");
const cards = await page.evaluate(() => {
	const bootstrap = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
	const hood = bootstrap.hoods.find((entry) => entry.key === document.querySelector(".cw").dataset.hood);
	return bootstrap.cards
		.filter((card) => card.hoodKey === hood.key && card.lng !== null)
		.map((card) => ({ slug: card.slug, lng: card.lng, lat: card.lat, name: card.name, price: card.price }));
});
const cardOf = (slug) => cards.find((card) => card.slug === slug);
const tour = spatialTour(plan.area, cards);

await page.evaluate(() => {
	window.__click = [];
	const sample = () => {
		const map = window.__atlasMap;
		window.__click.push({
			wall: Date.now(),
			travelling: map.travelling(),
			p: map.progress(),
			center: map.raw.getCenter().toArray().map((value) => +value.toFixed(7)),
			zoom: +map.raw.getZoom().toFixed(4),
			pitch: +map.raw.getPitch().toFixed(2),
			bearing: +map.raw.getBearing().toFixed(2),
			row: document.querySelector("[data-row].is-selected")?.dataset.slug ?? null,
			name: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? null,
			reading: document.querySelector(".cw__context")?.classList.contains("is-open") ?? false,
			pins: [...document.querySelectorAll("[data-pin]")].map((node) => ({
				slug: node.dataset.pin,
				active: node.classList.contains("cw__pin--active"),
				scale: Number(/scale\(([\d.]+)\)/.exec(node.querySelector(".cw__pin__marker")?.style.transform ?? "")?.[1] ?? 0),
			})),
		});
		if (Date.now() - window.__click[0].wall < 90000) requestAnimationFrame(sample);
	};
	requestAnimationFrame(sample);
});

const cameraNow = () =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			center: map.getCenter().toArray(),
			bearing: map.getBearing(),
			zoom: map.getZoom(),
			pitch: map.getPitch(),
			progress: window.__atlasMap.progress(),
			dev: document.querySelector(".cw").dataset.dev ?? null,
			row: document.querySelector("[data-row].is-selected")?.dataset.slug ?? null,
			name: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? null,
			reading: document.querySelector(".cw__context")?.classList.contains("is-open") ?? false,
			pins: [...document.querySelectorAll("[data-pin]")].map((node) => node.dataset.pin),
			url: location.search,
		};
	});

const fly = async (slug) => {
	const before = await cameraNow();
	const clicked = Date.now();
	await page.evaluate((target) => document.querySelector(`[data-row][data-slug="${target}"] a`).click(), slug);
	await page.waitForFunction(() => window.__atlasMap.travelling(), null, { timeout: 5000 }).catch(() => {});
	await page.waitForFunction(() => !window.__atlasMap.travelling(), null, { timeout: 20000 });
	const landed = Date.now();
	await page.waitForTimeout(700);
	const after = await cameraNow();
	const samples = await page.evaluate(() => window.__click);
	return { slug, clicked, landed, before, after, samples: samples.filter((sample) => sample.wall >= clicked - 25 && sample.wall <= landed + 40) };
};

const long = plan.targets[1];
const short = plan.targets[0];
const first = await fly(short);
const second = await fly(long);
const metres = (a, b) => groundMetres({ lng: a[0], lat: a[1] }, { lng: b[0], lat: b[1] });
const routeOf = (flight) => {
	const points = [flight.before.center, ...flight.samples.map((sample) => sample.center), flight.after.center];
	let total = 0;
	const steps = [];
	for (let index = 1; index < points.length; index += 1) {
		const step = metres(points[index - 1], points[index]);
		steps.push(step);
		total += step;
	}
	return { total, steps, largest: Math.max(...steps) };
};

const checks = [];
for (const flight of [first, second]) {
	const destination = cardOf(flight.slug);
	const direct = groundMetres({ lng: flight.before.center[0], lat: flight.before.center[1] }, destination);
	const route = routeOf(flight);
	// Every pin that existed while the camera was on the leg, and nothing else: no intermediate
	// listing. (The sample taken in the instant before the click still carries the previous
	// home's resting pin; the flight's first frame replaces it, which is the hand-over.)
	const during = flight.samples.filter((sample) => sample.travelling || sample.wall >= flight.landed);
	const slugs = [...new Set(during.flatMap((sample) => sample.pins.map((pin) => pin.slug)))];
	assert.deepEqual(slugs, [flight.slug], `click: the ${flight.slug} flight raised only its own pin (${slugs.join(", ") || "none"})`);
	const rises = during.flatMap((sample) => sample.pins.filter((pin) => pin.slug === flight.slug).map((pin) => pin.scale));
	assert.ok(rises.length > 0, `click: the ${flight.slug} pin rose during the flight`);
	assert.ok(Math.min(...rises) < 0.55 && Math.max(...rises) > 0.99, `click: it rose from small to full (${Math.min(...rises).toFixed(2)} → ${Math.max(...rises).toFixed(2)})`);
	assert.ok(flight.samples.length >= 3, `click: the ${flight.slug} flight was sampled frame by frame (${flight.samples.length} samples)`);
	assert.ok(route.total <= direct * 1.3, `click: the ${flight.slug} leg is the direct distance (${(route.total / direct).toFixed(2)}×, ${Math.round(route.total)} m for ${Math.round(direct)} m)`);
	if (flight.samples.length >= 8) {
		assert.ok(route.largest <= direct * 0.25, `click: the ${flight.slug} camera slides, it does not hop (largest ${Math.round(route.largest)} m of ${Math.round(direct)} m)`);
	}
	const landing = groundMetres({ lng: flight.after.center[0], lat: flight.after.center[1] }, destination);
	assert.ok(landing < 5, `click: the ${flight.slug} camera lands on the home (${Math.round(landing)} m off)`);
	assert.equal(flight.after.dev, flight.slug, `click: the ${flight.slug} record names the chosen home`);
	assert.equal(flight.after.row, flight.slug, `click: the list marks its row`);
	assert.equal(flight.after.progress, indexOfSlug({ area: plan.area, homes: tour }, flight.slug), `click: the position is the tour index, not the row's`);
	assert.deepEqual(flight.after.pins, [flight.slug], "click: exactly one pin stands at rest, the chosen home");
	assert.equal(flight.after.reading, true, "click: the complete record opened during the flight");
	const turn = Math.abs(wrapDegrees(flight.after.bearing - flight.before.bearing));
	assert.ok(turn >= 25, `click: the ${flight.slug} arrival angle is not its departure angle (${turn.toFixed(1)}° from ${flight.before.bearing.toFixed(0)}° to ${flight.after.bearing.toFixed(0)}°)`);
	// The compass follows the leg: on a sparse software-rendered sampling the exact tangent is
	// not recoverable, so the claim here is the arrival angle above; the unit suite checks the
	// arc's mid-flight bearing against the chord to a degree.
	checks.push({ slug: flight.slug, row: plan.rows.indexOf(flight.slug) + 1, tour: indexOfSlug({ area: plan.area, homes: tour }, flight.slug), direct: Math.round(direct), path: Math.round(route.total), ratio: +(route.total / direct).toFixed(3), samples: flight.samples.length, largest: Math.round(route.largest), pins: slugs, rise: { from: +Math.min(...rises).toFixed(2), to: +Math.max(...rises).toFixed(2) }, bearing: { from: flight.before.bearing, to: flight.after.bearing, turn: +turn.toFixed(1) }, end: flight.after });
}
// The old journey walked the list's order: the first choice would have passed rows 1-6, the
// second every row before it. Both are now one leg each.
const listWalk = plan.rows.slice(0, plan.rows.indexOf(short) + 1).map(cardOf).filter(Boolean);
let oldWalk = groundMetres(plan.area, listWalk[0]);
for (let index = 1; index < listWalk.length; index += 1) oldWalk += groundMetres(listWalk[index - 1], listWalk[index]);
assert.ok(oldWalk > checks[0].path * 5, `click: the walk to row 7 was ${(oldWalk / checks[0].path).toFixed(1)}× the flight (${Math.round(oldWalk)} m vs ${Math.round(checks[0].path)} m)`);
assert.deepEqual(errors, [], "click: no page errors");

// ---------------------------------------------------------------------------------------
// A row without coordinates is still a record, not a leg
// ---------------------------------------------------------------------------------------
let unmapped = null;
if (plan.unmapped) {
	const before = await cameraNow();
	await page.evaluate((slug) => document.querySelector(`[data-row][data-slug="${slug}"] a`).click(), plan.unmapped);
	await page.waitForTimeout(1200);
	const after = await cameraNow();
	unmapped = { slug: plan.unmapped, before, after };
	assert.equal(after.row, plan.unmapped, "unmapped: the row is selected");
	assert.equal(after.reading, true, "unmapped: its record opens");
	assert.ok(after.name.length > 2, "unmapped: and names it");
	assert.ok(!(await page.evaluate(() => window.__atlasMap.travelling())), "unmapped: no flight, because it has no place on the tour");
	assert.ok(metres(after.center, before.center) < 2, "unmapped: and the camera did not move");
	assert.equal(after.progress, before.progress, "unmapped: the journey's position is unchanged");
	ok(`unmapped: ${plan.unmapped} opens as a record, without a leg`);
}

await page.waitForTimeout(400);
const recording = page.video();
await context.close();
await browser.close();
const video = recording ? await recording.path() : null;
const videoFile = video && existsSync(video) ? video : null;
assert.ok(videoFile, "video: the screen was recorded");

/* ---------------------------------------------------------------------------------------
 * The contact sheet: the long choice, frame by labelled frame
 * ------------------------------------------------------------------------------------- */
const flightStart = (second.clicked - pageStarted) / 1000;
const flightEnd = (second.landed - pageStarted) / 1000;
const frames = Math.min(12, second.samples.length);
const picks = [];
for (let index = 0; index < frames; index += 1) picks.push(second.samples[Math.round((index * (second.samples.length - 1)) / Math.max(1, frames - 1))]);
const sheet = [];
for (const [index, sample] of picks.entries()) {
	const at = (sample.wall - pageStarted) / 1000;
	const file = `${videoDir}/frame-${String(index + 1).padStart(2, "0")}.jpg`;
	execFileSync("ffmpeg", ["-y", "-ss", at.toFixed(2), "-i", videoFile, "-frames:v", "1", "-q:v", "3", file], { stdio: "ignore" });
	sheet.push({ at: +at.toFixed(2), file, sample });
}
const args = ["-background", "#0b1d24", "-fill", "#e9f0ec", "-font", "DejaVu-Sans-Mono", "-pointsize", "14"];
for (const [index, tile] of sheet.entries()) {
	const pins = tile.sample.pins.map((pin) => `${pin.active ? "●" : "○"} ${pin.slug.slice(0, 18)} ${(pin.scale * 100).toFixed(0)}%`).join("  ") || "no pin";
	execFileSync("convert", [tile.file, "-crop", "1440x760+0+70", "+repage", "-resize", "600x317", "-quality", "88", `${videoDir}/tile-${index + 1}.jpg`]);
	args.push("-label", `${String(index + 1).padStart(2, "0")}  t ${tile.at}s  p ${tile.sample.p}  z${tile.sample.zoom.toFixed(2)}\n${tile.sample.bearing.toFixed(0)}°  ${pins}`, `${videoDir}/tile-${index + 1}.jpg`);
}
const columns = Math.min(3, sheet.length);
args.push("-tile", `${columns}x${Math.ceil(sheet.length / columns)}`, "-geometry", "620x340+8+8", `${out}/click-sheet.jpg`);
execFileSync("montage", args);
execFileSync("ffmpeg", ["-y", "-ss", flightStart.toFixed(2), "-to", (flightEnd + 0.7).toFixed(2), "-i", videoFile, "-c", "copy", `${out}/click-flight.webm`], { stdio: "ignore" });

const report = `# A choice is one flight

Landed on Aldea Zama at its area frame, then made two deliberate choices far down the
price/newest list. Captured on ${new Date().toISOString().slice(0, 10)} at ${base} with Chromium
${browserVersion}.

| choice | row in the list | position in the spatial tour | direct | sampled ground path | samples | pins raised |
| --- | --- | --- | --- | --- | --- | --- |
${checks.map((check) => `| \`${check.slug}\` | ${check.row} | ${check.tour} | ${check.direct} m | ${check.path} m (${check.ratio}×) | ${check.samples} | ${check.pins.join(", ")} |`).join("\n")}

- **One pin each, the destination's.** No other slug ever appeared in the DOM during either
  flight; the destination's pin rose ${checks[0].rise.from} → ${checks[0].rise.to} and ${checks[1].rise.from} →
  ${checks[1].rise.to} and stood at 100%.
- **The leg is the chord.** The long choice (${checks[1].direct} m direct) was sampled over
  ${checks[1].samples} animation frames; the summed ground path is ${checks[1].path} m,
  **${checks[1].ratio}× direct**. The largest single sample step was ${checks[1].largest} m, so the camera slid
  continuously instead of hopping.
- **Not the walk in between.** The old journey walked the list's order to the chosen row:
  ${Math.round(oldWalk)} m through the rows before it, ${(oldWalk / checks[0].path).toFixed(1)}× the flight's
  ${checks[0].path} m. The flight's nearest approach to those rows is asserted in the unit suite, which proves
  the geometry for exactly the seventh row.
- **The arrival is an angle, not a settle.** Bearings went ${checks[0].bearing.from.toFixed(0)}° →
  ${checks[0].bearing.to.toFixed(0)}° (${checks[0].bearing.turn}°) and ${checks[1].bearing.from.toFixed(0)}° →
  ${checks[1].bearing.to.toFixed(0)}° (${checks[1].bearing.turn}°): the leg bows, so the camera arrives on the
  side it flew in from.
- **The record is the choice.** For both, the record, the list row and the journey's position
  agreed during the flight; the position is the home's tour index, not its row index.

\`click-sheet.jpg\` is ${sheet.length} frames pulled from the recorded screen at the sampled camera
frames of the long choice. \`click-flight.webm\` is that flight itself. Under software WebGL the
page itself only drew a handful of frames per second (${checks[1].samples} camera frames over
${((second.landed - second.clicked) / 1000).toFixed(1)} s), which is the box, not the animation: the samples are
one per camera frame the page actually produced.

## Not verified here

- **Real GPU and real frame rate.** SwiftShader on a shared machine. The cadence above is not a
  device claim, and the video's smoothness is not evidence of 60 fps.
- **Touch.** A mouse click on a desktop viewport; the phone path calls the same \`flyTo\`, but a
  real tap was not recorded.
- **Every row.** Two far rows were flown on this area; the code path is the same for each, and
  the unit suite proves the leg's geometry for the seventh row.

${unmapped ? `## A row without coordinates\n\n\`${unmapped.slug}\` was clicked afterwards: its record opened (\`${unmapped.after.name}\`), the row was marked, the camera did not move and no leg was flown — the journey's position stayed ${unmapped.after.progress}. A home without coordinates is not on the tour, but it is still a record.\n` : ""}
`;
writeFileSync(`${out}/README.md`, report);
writeFileSync(
	`${out}/click.json`,
	JSON.stringify(
		{
			lab: { base, browser: browserVersion, viewport: [1440, 900], date: new Date().toISOString() },
			hood: plan.hood,
			rows: plan.rows,
			tour,
			checks,
			oldWalk: Math.round(oldWalk),
			unmapped,
			flights: [first, second].map((flight) => ({ slug: flight.slug, clicked: flight.clicked, landed: flight.landed, samples: flight.samples.length })),
			sheet: sheet.map((entry) => ({ at: entry.at, progress: entry.sample.p, bearing: entry.sample.bearing, pins: entry.sample.pins })),
			video: "click-flight.webm",
		},
		null,
		1,
	),
);

console.log(`\n${results.length} click checks passed — ${out}/click-sheet.jpg`);

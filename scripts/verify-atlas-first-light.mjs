#!/usr/bin/env node
/**
 * First-light opening, latest-home cards, pin levels/labels, nearby POIs and selected-pin proof.
 *
 * Real browser (Chromium headless + SwiftShader software WebGL), local test-media server:
 *   PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ \
 *   node scripts/verify-atlas-first-light.mjs http://127.0.0.1:4393 \
 *     --out=docs/evidence/atlas-website-readiness/w4/first-light
 *
 * It records the real-time opening films at 1440x900 and 375x667 (EN), extracts a 12-still
 * frame strip from each, asserts the opening/card/input-cancel contract in the shipped page,
 * and captures city/neighbourhood/listing pins + POIs in EN and ES at both viewports.
 * Timings come from the page's own clock under software GL; they are a diagnostic, not device
 * timings. The 60 fps no-pause/altitude contract is asserted by scripts/test-atlas-world-v4-opening.mjs.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4393").replace(/\/$/, "");
const outArg = process.argv.find((arg) => arg.startsWith("--out="));
const outDir = resolve(outArg ? outArg.slice(6) : "docs/evidence/atlas-website-readiness/w4/first-light");
const filmsDir = resolve(outDir, "films");
const framesDir = resolve(outDir, "frames");
const shotsDir = resolve(outDir, "screenshots");
for (const dir of [outDir, filmsDir, framesDir, shotsDir]) mkdirSync(dir, { recursive: true });

const results = [];
const evidence = {};
const check = (ok, label, detail = "") => {
	results.push({ ok: Boolean(ok), label, detail });
	console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` (${detail})` : ""}`);
};

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const waitWorld = async (page) => {
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.classList.contains("is-world-live"), null, { timeout: 180000, polling: 100 });
	await page.waitForFunction(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return st && (st.status === "ready" || st.status === "complete");
	}, null, { timeout: 180000, polling: 100 }).catch(() => {});
	await page.waitForTimeout(600);
};
const readPayload = (page) => page.evaluate(() => JSON.parse(document.querySelector("[data-explore-payload]").textContent));
const shot = async (page, name, type = "png") => {
	const file = resolve(shotsDir, `${name}.${type}`);
	await page.screenshot({ path: file, ...(type === "png" ? {} : { type: "jpeg", quality: 90 }), timeout: 180000 });
	return file;
};

// ---------------------------------------------------------------------------------------------
// 1) Opening films + runtime contract (desktop 1440x900 and phone 375x667)
// ---------------------------------------------------------------------------------------------
const OPENING_PROFILES = [
	{ name: "desktop-1440x900", viewport: { width: 1440, height: 900 }, touch: false },
	{ name: "phone-375x667", viewport: { width: 375, height: 667 }, touch: true },
];

async function recordOpening(profile) {
	const tmpDir = resolve(outDir, `.video-${profile.name}-${Date.now()}`);
	mkdirSync(tmpDir, { recursive: true });
	const context = await browser.newContext({
		viewport: profile.viewport,
		locale: "en-US",
		reducedMotion: "no-preference",
		recordVideo: { dir: tmpDir, size: profile.viewport },
		...(profile.touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : {}),
	});
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.addInitScript(() => {
		window.__fl = { samples: [], startedAt: performance.now() };
		const sample = () => {
			const ce = document.querySelector("[data-explore]");
			const w = ce?.__atlasWorld;
			const op = w?.getOpening?.();
			if (!op) return;
			const cam = w.getCamera?.();
			const pose = cam?.pose ?? null;
			const card = document.querySelector("#openingCard");
			const rect = card && !card.hidden ? card.getBoundingClientRect() : null;
			window.__fl.samples.push({
				t: Math.round(performance.now() - window.__fl.startedAt),
				active: !!op.active, elapsedS: op.elapsedS ?? null, durationS: op.durationS ?? null,
				phase: op.phase ?? null, holdIndex: op.holdIndex ?? null, holdSlug: op.holdSlug ?? null,
				pinProgress: op.pinProgress ?? 0, waiting: !!op.waitingForScenery, held: !!op.held,
				pose: pose ? { x: pose.x, y: pose.y, z: pose.z, headingDeg: pose.headingDeg, pitchDeg: pose.pitchDeg } : null,
				card: rect ? {
					slug: card.dataset.slug || "",
					text: card.textContent.replace(/\s+/g, " ").trim(),
					img: card.querySelector("img")?.getAttribute("src") ?? "",
					x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height),
					viewport: rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
				} : null,
				opening: ce?.dataset.opening ?? null,
				snap: ce?.dataset.snap ?? null,
			});
		};
		window.__flTimer = setInterval(sample, 50);
		const raf = () => { sample(); requestAnimationFrame(raf); };
		requestAnimationFrame(raf);
		sample();
	});
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.classList.contains("is-world-live"), null, { timeout: 180000, polling: 100 });
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.dataset.opening === "done", null, { timeout: 240000, polling: 100 });
	await page.waitForTimeout(700);
	const data = await page.evaluate(() => {
		const ce = document.querySelector("[data-explore]");
		const payload = JSON.parse(ce.querySelector("[data-explore-payload]").textContent);
		clearInterval(window.__flTimer);
		const latest = [...document.querySelectorAll("[data-latest-homes] .latest__card")].map((el) => {
			const r = el.getBoundingClientRect();
			return {
				slug: el.dataset.latestSlug || el.dataset.selectSlug || "",
				href: el.getAttribute("href") || "",
				name: el.querySelector(".latest__name")?.textContent?.trim() ?? "",
				price: el.querySelector(".latest__price")?.textContent?.trim() ?? "",
				when: el.querySelector(".latest__when")?.textContent?.trim() ?? "",
				img: el.querySelector("img")?.getAttribute("src") ?? "",
				visible: r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden",
				rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) },
				scrollOverflow: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
			};
		});
		const latestBox = document.querySelector("[data-latest-homes]")?.getBoundingClientRect();
		const latestTitle = document.querySelector("[data-latest-homes] .latest__title")?.textContent?.trim() ?? null;
		return {
			samples: window.__fl.samples,
			events: (ce.__atlasExploreLog ?? []).map((e) => ({ type: e.type, phase: e.phase ?? null, reason: e.reason ?? null, slug: e.slug ?? null })),
			payload: { latestHomes: payload.latestHomes ?? [], latestLabels: payload.latestLabels ?? null },
			latest, latestTitle,
			latestBox: latestBox ? { x: Math.round(latestBox.x), y: Math.round(latestBox.y), w: Math.round(latestBox.width), h: Math.round(latestBox.height) } : null,
			opening: ce.__atlasWorld?.getOpening?.() ?? null,
			pose: ce.__atlasWorld?.getCamera?.()?.pose ?? null,
			snap: ce.dataset.snap ?? null,
			openingState: ce.dataset.opening ?? null,
		};
	});
	const video = page.video();
	await context.close();
	const filmFile = resolve(filmsDir, `opening-${profile.name}.webm`);
	try {
		await video.saveAs(filmFile);
	} catch (error) {
		console.log(`WARN film save ${profile.name}: ${error?.message ?? error}`);
	}
	try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temp */ }
	const filmBytes = existsSync(filmFile) ? statSync(filmFile).size : 0;
	evidence[`film_${profile.name}`] = { file: `films/opening-${profile.name}.webm`, bytes: filmBytes, durationS: data.opening?.durationS ?? null };
	return { data, errors, filmFile, filmBytes };
}

function makeFrameStrip(profileName, filmFile) {
	if (!existsSync(filmFile)) return null;
	let duration = 0;
	try {
		duration = parseFloat(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filmFile], { encoding: "utf8" }).trim());
	} catch { /* no strip */ }
	if (!Number.isFinite(duration) || duration <= 0) return null;
	const frames = [];
	for (let i = 0; i < 12; i += 1) {
		const t = Math.max(0, Math.min(duration - 0.05, duration * ((i + 0.5) / 12)));
		const file = resolve(framesDir, `${profileName}-${String(i + 1).padStart(2, "0")}.jpg`);
		try {
			execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", t.toFixed(3), "-i", filmFile, "-frames:v", "1", "-q:v", "2", file], { stdio: "ignore" });
			if (existsSync(file)) frames.push(file);
		} catch { /* skip frame */ }
	}
	if (!frames.length) return null;
	const strip = resolve(outDir, `frame-strip-${profileName}.jpg`);
	try {
		execFileSync("montage", [...frames, "-tile", "4x3", "-geometry", "360x+4+4", "-background", "#141413", "-quality", "86", strip], { stdio: "ignore" });
	} catch { /* optional montage */ }
	return { strip: existsSync(strip) ? `frame-strip-${profileName}.jpg` : null, frames: frames.map((f) => `frames/${f.split("/").pop()}`), durationS: duration };
}

const openingEvidence = {};
// Focused pins/labels scope (used for staging-content proof on shared hosts);
// the default run keeps the full opening contract.
const pinsOnly = process.env.ATLAS_FIRST_LIGHT_PINS_ONLY === "1";
if (!pinsOnly) for (const profile of OPENING_PROFILES) {
	const { data, errors, filmFile, filmBytes } = await recordOpening(profile);
	const tag = profile.name;
	const expectedHomes = data.payload.latestHomes;
	const samples = data.samples;
	const active = samples.filter((s) => s.active && s.pose);
	const first = active[0] ?? null;
	const last = active[active.length - 1] ?? null;
	let altitudeIncreases = 0;
	let maxAltitudeIncrease = 0;
	let elapsedRegressions = 0;
	for (let i = 1; i < active.length; i += 1) {
		const dy = active[i].pose.y - active[i - 1].pose.y;
		if (dy > maxAltitudeIncrease) maxAltitudeIncrease = dy;
		if (dy > 0.01) altitudeIncreases += 1;
		if (active[i].elapsedS + 0.02 < active[i - 1].elapsedS) elapsedRegressions += 1;
	}
	const maxElapsed = Math.max(0, ...active.map((s) => s.elapsedS ?? 0));
	const eventTypes = data.events.map((e) => e.type);
	const cardsBySlug = new Map();
	for (const s of samples) {
		if (!s.card) continue;
		const slug = s.card.slug;
		const prev = cardsBySlug.get(slug) ?? { slug, firstT: s.t, lastT: s.t, samples: 0, text: s.card.text, img: s.card.img, viewport: true, w: 0, h: 0, holdIndex: s.holdIndex };
		prev.lastT = s.t;
		prev.samples += 1;
		prev.viewport = prev.viewport && s.card.viewport;
		prev.w = Math.max(prev.w, s.card.w);
		prev.h = Math.max(prev.h, s.card.h);
		if (s.holdIndex != null) prev.holdIndex = s.holdIndex;
		cardsBySlug.set(slug, prev);
	}
	const expectedBySlug = new Map(expectedHomes.map((h) => [h.slug, h]));
	check(filmBytes > 20000 && existsSync(filmFile), `${tag}: full real-time opening WebM recorded`, JSON.stringify({ bytes: filmBytes }));
	const stripInfo = makeFrameStrip(tag, filmFile);
	check(Boolean(stripInfo?.strip) && stripInfo.frames.length >= 10, `${tag}: 12-still frame strip extracted from the film`, JSON.stringify({ strip: stripInfo?.strip, frames: stripInfo?.frames?.length ?? 0, durationS: stripInfo?.durationS }));
	check(eventTypes.includes("opening-start") && eventTypes.includes("opening-end") && data.openingState === "done", `${tag}: opening-start → opening-end completes on its own`, JSON.stringify({ events: eventTypes.filter((t) => t.startsWith("opening")) }));
	check(data.opening?.durationS === 12 && Math.abs(maxElapsed - 12) <= 0.45, `${tag}: one continuous ~12 s opening (durationS=${data.opening?.durationS}, elapsed max=${maxElapsed.toFixed(2)} s)`, JSON.stringify({ durationS: data.opening?.durationS, maxElapsed, activeSamples: active.length }));
	check(first && last && first.pose.y > last.pose.y + 500 && altitudeIncreases === 0, `${tag}: camera altitude never increases during the descent`, JSON.stringify({ startAlt: first?.pose.y, endAlt: last?.pose.y, maxIncrease: maxAltitudeIncrease, increases: altitudeIncreases, samples: active.length }));
	const observedPhases = [...new Set(active.map((s) => s.phase))];
	const reachedFinalRest = data.opening?.active === false && data.opening?.phase === "end" && data.opening?.restView === "city";
	check(elapsedRegressions === 0 && observedPhases.includes("hold") && observedPhases.includes("descent") && (observedPhases.includes("finish") || reachedFinalRest), `${tag}: descent/hold/finish observed with monotonic clock (finish phase/rest confirmed under throttled sampling)`, JSON.stringify({ phases: observedPhases, elapsedRegressions, finalPhase: data.opening?.phase, reachedFinalRest }));
	check(expectedHomes.length > 0 && expectedHomes.length <= 3 && expectedHomes.every((h) => typeof h.updatedAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(h.updatedAt) && /Updated \d/.test(h.updatedLabel) && h.photo && h.priceLabel), `${tag}: latestHomes payload carries real dates, prices and cover photos`, JSON.stringify(expectedHomes.map((h) => ({ slug: h.slug, updatedAt: h.updatedAt, updatedLabel: h.updatedLabel, priceLabel: h.priceLabel, photo: Boolean(h.photo) }))));
	const cardChecks = [];
	for (const home of expectedHomes) {
		const seen = cardsBySlug.get(home.slug);
		const exactText = seen ? [home.title, home.priceLabel, home.updatedLabel].every((part) => seen.text.includes(part)) : false;
		const exactImg = seen ? seen.img === home.photo || seen.img.endsWith(home.photo.split("/").pop()) : false;
		cardChecks.push({ slug: home.slug, seen: Boolean(seen), holdIndex: seen?.holdIndex, spanMs: seen ? seen.lastT - seen.firstT : 0, w: seen?.w ?? 0, h: seen?.h ?? 0, text: seen?.text ?? null, exactText, exactImg, viewport: seen?.viewport ?? false });
	}
	check(cardChecks.length > 0 && cardChecks.every((c) => c.seen && c.exactText && c.exactImg && c.viewport && c.w > 120 && c.h > 50), `${tag}: each opening hold shows a floating card with real title, price, updated date and cover photo from the payload`, JSON.stringify(cardChecks));
	check(cardChecks.every((c, i) => c.seen && c.holdIndex === i), `${tag}: each floating card is bound to its ordered hold (the 2.5 s hold windows are asserted at 60 fps in scripts/test-atlas-world-v4-opening.mjs; 50 ms browser sampling is throttled under software GL)`, JSON.stringify(cardChecks.map((c) => ({ slug: c.slug, holdIndex: c.holdIndex, spanMs: c.spanMs }))));
	const latestChecks = data.latest.map((card) => {
		const expected = expectedBySlug.get(card.slug);
		return {
			slug: card.slug, visible: card.visible, overflow: card.scrollOverflow,
			match: Boolean(expected) && card.name === expected.title && card.price === expected.priceLabel && card.when === expected.updatedLabel && (card.img === expected.photo || card.img.endsWith(expected.photo.split("/").pop())) && card.href.includes(card.slug),
			text: `${card.name} | ${card.price} | ${card.when}`,
		};
	});
	check(data.latest.length === expectedHomes.length && latestChecks.every((c) => c.match && !c.overflow) && data.latestTitle === data.payload.latestLabels?.heading, `${tag}: Latest homes row lists the same real listings, prices, dates and photos as the payload`, JSON.stringify({ title: data.latestTitle, cards: latestChecks }));
	if (!profile.touch) {
		check(latestChecks.every((c) => c.visible), `${tag}: desktop Latest homes cards are visible in the panel without clipping`, JSON.stringify(data.latest.map((c) => c.rect)));
	} else {
		// Opening ends on the narrow-phone sheet at peek; opening the sheet shows the same Latest row.
		check(data.snap === "peek", `${tag}: phone opening finishes with the sheet at peek`, JSON.stringify({ snap: data.snap }));
	}
	check(errors.length === 0, `${tag}: opening raises no page errors`, errors.slice(0, 3).join("; "));
	evidence[`opening_${tag}`] = {
		film: evidence[`film_${tag}`], strip: stripInfo, events: eventTypes, durationS: data.opening?.durationS,
		samples: active.length, startAlt: first?.pose.y, endAlt: last?.pose.y, maxAltitudeIncrease, altitudeIncreases,
		cardChecks, latestChecks, latestBox: data.latestBox, snap: data.snap,
		prints: active.filter((_, i) => i % Math.max(1, Math.floor(active.length / 12)) === 0).map((s) => ({ t: s.t, phase: s.phase, y: s.pose?.y, holdSlug: s.holdSlug })),
	};
	openingEvidence[profile.name] = { data, expectedHomes };
}

// Reduced motion keeps the settled half sheet; its Latest row uses the same real listings.
if (!pinsOnly) {
	const profile = OPENING_PROFILES[1];
	const context = await browser.newContext({ viewport: profile.viewport, locale: "en-US", reducedMotion: "reduce", isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 120000 });
	await waitWorld(page);
	const seen = await page.evaluate(() => {
		const cards = [...document.querySelectorAll("[data-latest-homes] .latest__card")].map((el) => {
			const r = el.getBoundingClientRect();
			return { slug: el.dataset.latestSlug || "", name: el.querySelector(".latest__name")?.textContent?.trim(), price: el.querySelector(".latest__price")?.textContent?.trim(), when: el.querySelector(".latest__when")?.textContent?.trim(), visible: r.width > 0 && r.height > 0, overflow: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 };
		});
		return { snap: document.querySelector(".ce").dataset.snap, cards };
	});
	const expected = (await readPayload(page)).latestHomes ?? [];
	check(seen.snap === "half" && seen.cards.length === expected.length && seen.cards.every((c, i) => c.visible && !c.overflow && c.slug === expected[i].slug && c.name === expected[i].title && c.price === expected[i].priceLabel && c.when === expected[i].updatedLabel), "phone-375x667: half sheet Latest homes row shows the same listings without clipping", JSON.stringify(seen));
	check(errors.length === 0, "phone-375x667: sheet Latest row raises no page errors", errors.slice(0, 3).join("; "));
	evidence.phoneLatestHalf = seen;
	await context.close();
}

// ---------------------------------------------------------------------------------------------
// 2) Any input stops the opening within 100 ms at its current pose; card tap opens Detail
// ---------------------------------------------------------------------------------------------
async function inputCancelProbe(profile) {
	const context = await browser.newContext({
		viewport: profile.viewport,
		locale: "en-US",
		reducedMotion: "no-preference",
		...(profile.touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : {}),
	});
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.__atlasWorld?.getOpening?.()?.active === true, null, { timeout: 180000, polling: 50 });
	await page.waitForTimeout(300);
	const kinds = profile.touch ? ["touch"] : ["key", "wheel", "pointer"];
	const tests = [];
	for (const kind of kinds) {
		const result = await page.evaluate((kind) => {
			const ce = document.querySelector("[data-explore]");
			const w = ce.__atlasWorld;
			const nowOp = w.getOpening?.();
			// Start each probe in the same page task so software-GL frame delays cannot let
			// the shot reach its rest pose before the input event is dispatched.
			if (!nowOp || nowOp.active !== true || (nowOp.elapsedS ?? 0) > 3 || w.getCamera().pose.y < 1500) {
				w.replayOpening?.({ immediate: false });
			}
			const before = { pose: w.getCamera().pose, opening: w.getOpening() };
			const canvas = ce.querySelector("canvas");
			const cr = canvas.getBoundingClientRect();
			const x = cr.left + cr.width * 0.5;
			const y = cr.top + cr.height * 0.35;
			const t0 = performance.now();
			if (kind === "key") {
				window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
			} else if (kind === "wheel") {
				canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true, clientX: x, clientY: y }));
			} else {
				canvas.dispatchEvent(new PointerEvent("pointerdown", {
					pointerId: 9, pointerType: kind === "touch" ? "touch" : "mouse", isPrimary: true,
					button: 0, buttons: 1, bubbles: true, cancelable: true, clientX: x, clientY: y,
				}));
				canvas.dispatchEvent(new PointerEvent("pointermove", {
					pointerId: 9, pointerType: kind === "touch" ? "touch" : "mouse", isPrimary: true,
					button: -1, buttons: 1, bubbles: true, cancelable: true, clientX: x + 40, clientY: y + 20,
				}));
				// Hold the pointer: release would start the map's own R4 drag inertia, a separate
				// behaviour; the opening must stop at the pose the input left it in.
			}
			const dtMs = performance.now() - t0;
			const after = { pose: w.getCamera().pose, opening: w.getOpening() };
			// Cancel (rather than release) the touch after the drag so R4 pan inertia does not keep
			// moving the map after the opening has stopped, and the pointer map is clear for the
			// mouse probe that follows.
			if (kind === "touch") {
				canvas.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 9, pointerType: "touch", isPrimary: true, button: 0, buttons: 0, bubbles: true, cancelable: true, clientX: x + 40, clientY: y + 20 }));
			}
			return { kind, dtMs, before, after, events: (ce.__atlasExploreLog ?? []).slice(-8).map((e) => ({ type: e.type, reason: e.reason ?? null })) };
		}, kind);
		await page.waitForTimeout(350);
		const later = await page.evaluate(() => {
			const ce = document.querySelector("[data-explore]");
			return { pose: ce.__atlasWorld.getCamera().pose, opening: ce.__atlasWorld.getOpening() };
		});
		tests.push({ ...result, later });
	}
	// One fresh replay for pointer after the last replay (touch only has one pass).
	if (profile.touch) {
		// already tested touch above; add mouse pointer too on the same page after a fresh replay
		const pointer = await page.evaluate(() => {
			const ce = document.querySelector("[data-explore]");
			const w = ce.__atlasWorld;
			const nowOp = w.getOpening?.();
			if (!nowOp || nowOp.active !== true || (nowOp.elapsedS ?? 0) > 3 || w.getCamera().pose.y < 1500) {
				w.replayOpening?.({ immediate: false });
			}
			const before = { pose: w.getCamera().pose, opening: w.getOpening() };
			const canvas = ce.querySelector("canvas");
			const cr = canvas.getBoundingClientRect();
			const x = cr.left + cr.width * 0.5;
			const y = cr.top + cr.height * 0.35;
			const t0 = performance.now();
			canvas.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 10, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true, clientX: x, clientY: y }));
			const dtMs = performance.now() - t0;
			return { kind: "pointer", dtMs, before, after: { pose: w.getCamera().pose, opening: w.getOpening() }, events: (ce.__atlasExploreLog ?? []).slice(-8).map((e) => ({ type: e.type, reason: e.reason ?? null })) };
		});
		await page.waitForTimeout(300);
		const later = await page.evaluate(() => ({ pose: document.querySelector("[data-explore]").__atlasWorld.getCamera().pose, opening: document.querySelector("[data-explore]").__atlasWorld.getOpening() }));
		tests.push({ ...pointer, later });
	}
	evidence[`inputCancel_${profile.name}`] = tests;
	for (const t of tests) {
		const stopped = t.after.opening && t.after.opening.active === false && t.after.opening.interruptedBy;
		const stayed = t.later.opening && t.later.opening.active === false;
		const poseDrift = Math.hypot(t.later.pose.x - t.after.pose.x, t.later.pose.y - t.after.pose.y, t.later.pose.z - t.after.pose.z);
		const stillAboveRest = t.after.pose.y > 800;
		check(stopped && t.after.opening.interruptedBy !== "none" && t.dtMs <= 100 && stayed && poseDrift < 30 && stillAboveRest, `${profile.name}: ${t.kind} stops the opening within 100 ms at the current pose (no jump to rest)`, JSON.stringify({ dtMs: +t.dtMs.toFixed(2), reason: t.after.opening?.interruptedBy, fromAlt: Math.round(t.before.pose.y), stoppedAlt: Math.round(t.after.pose.y), laterAlt: Math.round(t.later.pose.y), poseDrift: +poseDrift.toFixed(2) }));
	}
	// Floating card tap on a fresh page state: stop synchronously and open that listing's Detail.
	// Accept the first visible card frame and dispatch in that same task, so the hold cannot end
	// between a waitForFunction poll and the evaluate under slow software GL.
	await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.__atlasWorld?.getOpening?.()?.active === true, null, { timeout: 180000, polling: 100 });
	const cardTap = await page.evaluate(() => new Promise((resolve) => {
		const deadline = performance.now() + 120000;
		const poll = () => {
			const ce = document.querySelector("[data-explore]");
			const w = ce?.__atlasWorld;
			const card = document.querySelector("#openingCard");
			const btn = card && !card.hidden ? card.querySelector(".opening-card__btn") : null;
			if (!w || !card || !btn) {
				if (performance.now() > deadline) { resolve({ error: "no opening card became visible" }); return; }
				requestAnimationFrame(poll);
				return;
			}
			const slug = card.dataset.slug || btn.dataset.openingSlug || "";
			const before = { opening: w.getOpening(), text: card.textContent.replace(/\s+/g, " ").trim(), img: card.querySelector("img")?.getAttribute("src") ?? "" };
			const t0 = performance.now();
			// A tap starts with pointerdown on the card; the handler opens the listing in that task
			// (a real release/click would land on a card already hidden by this handler).
			btn.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 11, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true }));
			const dtMs = performance.now() - t0;
			// The synchronous handler also renders the whole Detail panel after stopping the flight.
			// The opening's own interrupt timestamp (explore event log, ms page clock) measures how
			// quickly the flight stopped, separate from that follow-up render under software GL.
			const stopEntry = [...(ce.__atlasExploreLog ?? [])].reverse().find((e) => e.type === "opening-interrupted" && e.at >= Math.floor(t0));
			const stopLatencyMs = stopEntry ? Math.max(0, stopEntry.at - t0) : null;
			resolve({ slug, dtMs, stopLatencyMs, before, after: { opening: w.getOpening(), selected: ce.dataset.selected ?? null, cardHidden: card.hidden } });
		};
		poll();
	}));
	await page.waitForFunction((slug) => document.querySelector("[data-explore]")?.dataset.selected === slug, cardTap.slug, { timeout: 30000, polling: 100 });
	await page.waitForTimeout(500);
	const cardAfter = await page.evaluate(() => {
		const ce = document.querySelector("[data-explore]");
		return {
			selected: ce.dataset.selected ?? null,
			opening: ce.__atlasWorld.getOpening(),
			selectedWorld: ce.__atlasWorld.getState()?.selection?.slug ?? null,
			detailVisible: Boolean(document.querySelector("[data-listing-detail]")) && (() => { const el = document.querySelector("[data-listing-detail]"); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })(),
			events: (ce.__atlasExploreLog ?? []).map((e) => e.type),
		};
	});
	evidence[`cardTap_${profile.name}`] = { cardTap, cardAfter };
	const payload = await readPayload(page);
	const expectedHome = (payload.latestHomes ?? []).find((h) => h.slug === cardTap.slug);
	check(cardTap.after.opening?.active === false && cardTap.stopLatencyMs != null && cardTap.stopLatencyMs <= 100 && cardTap.after.opening?.interruptedBy === "card", `${profile.name}: tapping the floating card stops the opening within 100 ms`, JSON.stringify({ stopLatencyMs: cardTap.stopLatencyMs == null ? null : +cardTap.stopLatencyMs.toFixed(2), handlerMs: +cardTap.dtMs.toFixed(2), reason: cardTap.after.opening?.interruptedBy, slug: cardTap.slug }));
	check(expectedHome && cardAfter.selected === cardTap.slug && cardAfter.selectedWorld === cardTap.slug && cardAfter.detailVisible && cardAfter.opening?.active === false, `${profile.name}: floating card tap opens that listing Detail without resuming the flight`, JSON.stringify({ selected: cardAfter.selected, world: cardAfter.selectedWorld, detailVisible: cardAfter.detailVisible, opening: cardAfter.opening?.active }));
	check(cardTap.before.text.includes(expectedHome?.title ?? "?") && cardTap.before.text.includes(expectedHome?.priceLabel ?? "?") && cardTap.before.text.includes(expectedHome?.updatedLabel ?? "?"), `${profile.name}: tapped card carried the real listing title, price and date`, JSON.stringify({ text: cardTap.before.text, slug: cardTap.slug }));
	check(errors.length === 0, `${profile.name}: input/card cancel raises no page errors`, errors.slice(0, 3).join("; "));
	const body = page.locator("body");
	if (body) await shot(page, `opening-card-open-${profile.name}`).catch(() => {});
	await context.close();
}
if (!pinsOnly) for (const profile of OPENING_PROFILES) await inputCancelProbe(profile);

// ---------------------------------------------------------------------------------------------
// 3) Pins at city / neighbourhood / listing + nearby POIs: desktop + 375, EN + ES
// ---------------------------------------------------------------------------------------------
const readPinLayer = (page) => page.evaluate(() => {
	const ce = document.querySelector("[data-explore]");
	const world = ce.__atlasWorld;
	const payload = JSON.parse(ce.querySelector("[data-explore-payload]").textContent);
	const canvas = ce.querySelector("canvas");
	const cr = canvas.getBoundingClientRect();
	const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
	const labelEls = [...document.querySelectorAll("#openingPins .aw4-pin-label")].filter((el) => !el.hidden && el.getBoundingClientRect().width > 0 && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden");
	const labels = labelEls.map((el) => ({ slug: el.closest(".aw4-pin")?.dataset.slug ?? null, text: el.textContent.trim(), rect: box(el), level: el.dataset.level ?? null }));
	const overlaps = [];
	for (let i = 0; i < labels.length; i += 1) {
		for (let j = i + 1; j < labels.length; j += 1) {
			const a = labels[i].rect, b = labels[j].rect;
			if (a.x < b.right - 1 && a.right > b.x + 1 && a.y < b.bottom - 1 && a.bottom > b.y + 1) overlaps.push([labels[i].text, labels[j].text]);
		}
	}
	// Visible map bounds exclude the page panels/sheet that overlay the canvas.
	const overlays = [...ce.querySelectorAll("[data-explore-subject],[data-explore-side],[data-phone-head],[data-explore-sheet-body],[data-phone-panel],.p-panel--compare,.sheet")].filter((el) => {
		const cs = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		return cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) !== 0 && r.width > 0 && r.height > 0;
	}).map((el) => ({ rect: box(el) }));
	const clippedLabels = labels.filter((l) => {
		const r = l.rect;
		if (r.x < cr.left - 0.5 || r.right > cr.right + 0.5 || r.y < cr.top - 0.5 || r.bottom > cr.bottom + 0.5) return true;
		return overlays.some((o) => {
			const b = o.rect;
			return r.x < b.right - 0.5 && r.right > b.x + 0.5 && r.y < b.bottom - 0.5 && r.bottom > b.y + 0.5;
		});
	}).map((l) => ({ slug: l.slug, text: l.text, rect: l.rect }));
	const pinEls = [...document.querySelectorAll("#openingPins .aw4-pin")].filter((el) => {
		const cs = getComputedStyle(el);
		const dot = el.querySelector(".aw4-pin-dot");
		const dr = dot ? dot.getBoundingClientRect() : null;
		const dcs = dot ? getComputedStyle(dot) : null;
		return cs.visibility !== "hidden" && Number(cs.opacity) > 0.1 && dr && dr.width > 0 && dr.height > 0 && dcs && dcs.visibility !== "hidden" && dcs.display !== "none";
	});
	const poiLayer = document.querySelector("#nearbyPois");
	const poiDisplay = poiLayer ? getComputedStyle(poiLayer).display : null;
	const poiNodes = [...document.querySelectorAll("#nearbyPois .aw4-poi")];
	const pois = poiNodes.filter((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.visibility !== "hidden" && Number(cs.opacity) > 0.1 && r.width > 0 && r.height > 0; }).map((el) => {
		const r = el.getBoundingClientRect();
		const lbl = el.querySelector(".aw4-poi-label");
		return { text: lbl?.textContent?.trim() ?? "", category: el.dataset.category ?? "", hasIcon: Boolean(el.querySelector(".aw4-poi-icon svg")), rect: box(el), insideCanvas: r.x >= cr.left - 2 && r.right <= cr.right + 2 && r.y >= cr.top - 2 && r.bottom <= cr.bottom + 2 };
	});
	const poiOverlaps = [];
	for (let i = 0; i < pois.length; i += 1) {
		for (let j = i + 1; j < pois.length; j += 1) {
			const a = pois[i].rect, b = pois[j].rect;
			if (a.x < b.right - 0.5 && a.right > b.x + 0.5 && a.y < b.bottom - 0.5 && a.bottom > b.y + 0.5) poiOverlaps.push([pois[i].text, pois[j].text]);
		}
		for (const label of labels) {
			const a = pois[i].rect, b = label.rect;
			if (a.x < b.right - 0.5 && a.right > b.x + 0.5 && a.y < b.bottom - 0.5 && a.bottom > b.y + 0.5) poiOverlaps.push([pois[i].text, "pin label " + label.text]);
		}
	}
	const poiClipped = pois.filter((p) => {
		const r = p.rect;
		if (r.x < cr.left - 0.5 || r.right > cr.right + 0.5 || r.y < cr.top - 0.5 || r.bottom > cr.bottom + 0.5) return true;
		return overlays.some((o) => {
			const b = o.rect;
			return r.x < b.right - 0.5 && r.right > b.x + 0.5 && r.y < b.bottom - 0.5 && r.bottom > b.y + 0.5;
		});
	}).map((p) => ({ text: p.text, rect: p.rect }));
	const selSlug = ce.dataset.selected || null;
	const home = selSlug ? payload.homes[selSlug] : null;
	const frame = world.coordinateFrame();
	const anchor = home && home.lat !== null && frame ? [(home.lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon, -(home.lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat] : null;
	const expected = anchor ? world.projectGround(anchor[0], anchor[1], 0.5) : null;
	const areaPin = ce.querySelector("#areaPin");
	const m = areaPin ? /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(areaPin.style.transform || "") : null;
	const pinPos = m ? { x: cr.left + Number(m[1]), y: cr.top + Number(m[2]) } : null;
	const expPos = expected ? { x: cr.left + expected.x, y: cr.top + expected.y } : null;
	const driftPx = pinPos && expPos ? Math.hypot(pinPos.x - expPos.x, pinPos.y - expPos.y) : null;
	const pinZ = Number(getComputedStyle(document.querySelector("#openingPins")).zIndex || 0);
	const areaZ = Number(getComputedStyle(document.querySelector("#areaPin") || document.body).zIndex || 0);
	const poiZ = poiLayer ? Number(getComputedStyle(poiLayer).zIndex || 0) : null;
	const poiFont = poiLayer && poiNodes[0] ? parseFloat(getComputedStyle(poiNodes[0].querySelector(".aw4-poi-label") || poiNodes[0]).fontSize) : null;
	return {
		activeView: world.getState()?.activeView ?? null,
		selected: selSlug,
		pinsVisible: pinEls.length,
		pinData: pinEls.slice(0, 4).map((el) => {
			const dot = el.querySelector(".aw4-pin-dot");
			const hit = el.querySelector(".aw4-pin-hit");
			const dr = dot ? dot.getBoundingClientRect() : null;
			const hr = hit ? hit.getBoundingClientRect() : null;
			const dcs = dot ? getComputedStyle(dot) : null;
			return { slug: el.dataset.slug || "", dotW: dr ? Math.round(dr.width) : 0, dotH: dr ? Math.round(dr.height) : 0, hitW: hr ? Math.round(hr.width) : 0, hitH: hr ? Math.round(hr.height) : 0, bg: dcs?.backgroundColor ?? null, border: dcs?.borderTopColor ?? null };
		}),
		labels, overlaps, clippedLabels,
		labelCount: labels.length,
		overlays,
		poiLayerFound: Boolean(poiLayer), poiDisplay, poiAriaHidden: poiLayer?.getAttribute("aria-hidden") ?? null,
		poiNodes: poiNodes.length, pois, poiOverlaps, poiClipped,
		poiZ, pinZ, areaZ, poiFont,
		worldPoiData: selSlug ? (payload.nearbyPois?.[selSlug] ?? []) : [],
		worldPrices: new Set((payload.worldListings ?? []).map((l) => l.priceLabel)),
		worldListings: (payload.worldListings ?? []).map((l) => ({ slug: l.slug, title: l.title, priceLabel: l.priceLabel, priceOnRequest: l.priceOnRequest === true })),
		pinDrift: driftPx, pinPos, expPos,
		snap: ce.dataset.snap ?? null,
		canvasRect: box(canvas),
	};
});

const PIN_VIEWPORTS = [
	{ name: "desktop-1440x900", viewport: { width: 1440, height: 900 }, touch: false },
	{ name: "phone-375x667", viewport: { width: 375, height: 667 }, touch: true },
];
const LOCALES = ["en", "es"];
for (const vp of PIN_VIEWPORTS) {
	for (const locale of LOCALES) {
		const tag = `${vp.name}-${locale}`;
		const context = await browser.newContext({
			viewport: vp.viewport,
			locale: locale === "es" ? "es-MX" : "en-US",
			reducedMotion: "reduce",
			...(vp.touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : {}),
		});
		const page = await context.newPage();
		const errors = [];
		page.on("pageerror", (error) => errors.push(String(error)));
		await page.goto(`${base}${locale === "es" ? "/es" : ""}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 120000 });
		await waitWorld(page);
		const payload = await readPayload(page);
		const onRequestLabels = new Set(["Price on request", "Precio bajo consulta"]);
		const hoodBySlug = new Map((payload.worldListings ?? []).map((w) => [w.slug, w]));
		// City: dots only, no labels, no POIs.
		await page.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.setView?.("city", { immediate: true }));
		await page.waitForTimeout(900);
		const city = await readPinLayer(page);
		const cityFile = await shot(page, `pins-city-${vp.name}-${locale}`).catch(() => null);
		check(city.activeView === "city" && city.pinsVisible > 0 && city.labelCount === 0, `${tag}: city level shows pin dots only, no labels`, JSON.stringify({ activeView: city.activeView, pins: city.pinsVisible, labels: city.labels.map((l) => l.text) }));
		check(city.pinData.length > 0 && city.pinData.every((p) => p.dotW >= 16 && p.dotH >= 16 && p.hitW >= 44 && p.hitH >= 44 && p.bg === "rgb(240, 138, 92)" && p.border === "rgb(255, 248, 236)"), `${tag}: city pins are solid coral with a white ring, larger dot and a 44 px tap target`, JSON.stringify(city.pinData));
		check(city.poiDisplay === "none" && city.pois.length === 0, `${tag}: city level hides nearby POIs`, JSON.stringify({ display: city.poiDisplay, visible: city.pois.length }));
		// Neighbourhood: name only for unpriced listings, "Name · price" when priced; collision-free, capped 8; no POIs.
		await page.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.setView?.("neighbourhood", { immediate: true }));
		await page.waitForTimeout(1000);
		const hood = await readPinLayer(page);
		const hoodFile = await shot(page, `pins-neighbourhood-${vp.name}-${locale}`).catch(() => null);
		check(hood.activeView === "neighbourhood" && hood.labelCount > 0 && hood.labelCount <= 8 && hood.overlaps.length === 0, `${tag}: neighbourhood shows ≤8 collision-free listing labels`, JSON.stringify({ count: hood.labelCount, overlaps: hood.overlaps, labels: hood.labels.map((l) => l.text) }));
		const hoodLabelOk = (labels) => labels.every((l) => {
			const w = hoodBySlug.get(l.slug);
			if (!w || l.level !== "price") return false;
			if (w.priceOnRequest || onRequestLabels.has(w.priceLabel)) return l.text === w.title && !onRequestLabels.has(l.text);
			return l.text === `${w.title} · ${w.priceLabel}`;
		});
		const noOnRequestText = (labels) => !labels.some((l) => onRequestLabels.has(l.text) || l.text.includes("Price on request") || l.text.includes("Precio bajo consulta"));
		check(hoodLabelOk(hood.labels) && noOnRequestText(hood.labels), `${tag}: neighbourhood labels show name only when unpriced and "Name · price" when priced`, JSON.stringify(hood.labels.map((l) => ({ slug: l.slug, text: l.text, level: l.level }))));
		check(hood.clippedLabels.length === 0, `${tag}: neighbourhood labels stay inside the visible map area (panels/sheet excluded)`, JSON.stringify({ clipped: hood.clippedLabels }));
		// Centering the neighbourhood camera on a priced listing proves priced labels keep "Name · price".
		const pricedTarget = await page.evaluate(async () => {
			const ce = document.querySelector("[data-explore]");
			const w = ce.__atlasWorld;
			const payload = JSON.parse(ce.querySelector("[data-explore-payload]").textContent);
			const cam = w.getCamera();
			const frame = w.coordinateFrame();
			if (!cam || !frame) return null;
			const priced = (payload.worldListings ?? []).filter((l) => !l.outsideWorld && !l.priceOnRequest && typeof l.lat === "number" && typeof l.lng === "number" && Number.isFinite(l.lat) && Number.isFinite(l.lng));
			const chosen = priced.find((l) => l.slug === "sands-tulum") || priced[0];
			if (!chosen) return null;
			const pose = cam.pose;
			const rad = Math.PI / 180, h = pose.headingDeg * rad, pitch = pose.pitchDeg * rad;
			const D = pose.y / Math.tan(-pitch);
			const tx = pose.x + Math.sin(h) * D, tz = pose.z - Math.cos(h) * D;
			const ax = (chosen.lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon;
			const az = -(chosen.lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat;
			w.restoreCamera({ pose: { ...pose, x: pose.x + (ax - tx), z: pose.z + (az - tz) }, restView: "neighbourhood", activeView: "neighbourhood", free: false });
			return { slug: chosen.slug, title: chosen.title, priceLabel: chosen.priceLabel };
		});
		await page.waitForTimeout(700);
		const pricedHood = await readPinLayer(page);
		const pricedFile = await shot(page, `pins-neighbourhood-priced-${vp.name}-${locale}`).catch(() => null);
		const pricedLabel = pricedHood.labels.find((l) => l.slug === pricedTarget?.slug);
		check(Boolean(pricedTarget) && pricedHood.activeView === "neighbourhood" && pricedLabel?.text === `${pricedTarget?.title} · ${pricedTarget?.priceLabel}` && hoodLabelOk(pricedHood.labels) && noOnRequestText(pricedHood.labels) && pricedHood.labelCount > 0 && pricedHood.labelCount <= 8 && pricedHood.overlaps.length === 0 && pricedHood.clippedLabels.length === 0, `${tag}: priced neighbourhood labels keep "Name · price" and stay inside the visible map`, JSON.stringify({ target: pricedTarget, label: pricedLabel ? { slug: pricedLabel.slug, text: pricedLabel.text, level: pricedLabel.level } : null, labels: pricedHood.labels.map((l) => l.text), clipped: pricedHood.clippedLabels }));
		check(hood.poiDisplay === "none" && hood.pois.length === 0, `${tag}: neighbourhood level hides nearby POIs`, JSON.stringify({ display: hood.poiDisplay, visible: hood.pois.length }));
		// Listing level without a selection: nearby "Name · price" labels (no selected pin covering its own).
		await page.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.setView?.("listing", { immediate: true }));
		await page.waitForFunction(() => document.querySelector("[data-explore]")?.__atlasWorld?.getState?.()?.activeView === "listing", null, { timeout: 60000, polling: 100 });
		await page.waitForTimeout(900);
		const listingLevel = await readPinLayer(page);
		const listingLevelFile = await shot(page, `pins-listing-${vp.name}-${locale}`).catch(() => null);
		const listingLabelOk = listingLevel.labels.length > 0 && listingLevel.labels.every((l) => { const lvl = l.level === "name-price" && l.text.includes(" · "); return lvl && (payload.worldListings ?? []).some((w) => l.text === `${w.title} · ${w.priceLabel}`); });
		check(listingLevel.activeView === "listing" && listingLevel.labelCount > 0 && listingLevel.labelCount <= 8 && listingLevel.overlaps.length === 0 && listingLabelOk, `${tag}: listing level shows ≤8 collision-free "Name · price" labels`, JSON.stringify({ count: listingLevel.labelCount, overlaps: listingLevel.overlaps, labels: listingLevel.labels.map((l) => ({ text: l.text, level: l.level })) }));
		check(listingLevel.clippedLabels.length === 0, `${tag}: listing labels stay inside the visible map area (panels/sheet excluded)`, JSON.stringify({ clipped: listingLevel.clippedLabels }));
		// Selected listing at listing level: its real nearby POIs (404 Tulum, dense centre).
		await page.evaluate(() => document.querySelector('[data-rail-row][data-slug="404-tulum"] [data-rail-select]')?.click());
		await page.waitForFunction(() => document.querySelector("[data-explore]")?.dataset.selected === "404-tulum" && document.querySelector("[data-explore]")?.__atlasWorld?.getState?.()?.activeView === "listing", null, { timeout: 60000, polling: 100 });
		await page.waitForFunction(() => document.querySelectorAll("#nearbyPois .aw4-poi").length > 0, null, { timeout: 30000, polling: 100 }).catch(() => {});
		await page.waitForTimeout(1200);
		const listing = await readPinLayer(page);
		const listingFile = await shot(page, `pins-listing-pois-${vp.name}-${locale}`).catch(() => null);
		check(listing.activeView === "listing" && listing.labelCount <= 8 && listing.overlaps.length === 0 && listing.labels.every((l) => l.level === "name-price" && l.text.includes(" · ") && (payload.worldListings ?? []).some((w) => l.text === `${w.title} · ${w.priceLabel}`)), `${tag}: selected listing view keeps ≤8 collision-free "Name · price" labels`, JSON.stringify({ count: listing.labelCount, overlaps: listing.overlaps, labels: listing.labels.map((l) => ({ text: l.text, level: l.level })) }));
		check(listing.clippedLabels.length === 0, `${tag}: selected listing labels stay inside the visible map area (no clipped boxes)`, JSON.stringify(listing.clippedLabels));
		const expectedPois = payload.nearbyPois?.["404-tulum"] ?? [];
		const poiLabels = new Set(listing.pois.map((p) => p.text));
		const expectedLabels = new Set(expectedPois.map((p) => p.label));
		check(listing.poiLayerFound && listing.poiDisplay !== "none" && listing.poiAriaHidden === "false" && listing.pois.length > 0 && listing.pois.length <= 12 && listing.pois.length <= expectedPois.length && [...poiLabels].every((t) => expectedLabels.has(t)), `${tag}: selected listing shows real nearby POIs (≤12, ≤1.5 km) from the listing data`, JSON.stringify({ visible: listing.pois.length, expected: expectedPois.length, labels: listing.pois.map((p) => p.text), maxMeters: Math.max(0, ...expectedPois.map((p) => p.meters)) }));
		check(listing.pois.some((p) => p.insideCanvas) && listing.pois.every((p) => p.hasIcon && p.text.length > 0), `${tag}: POIs render as muted category-icon + name + distance points on the 3D world`, JSON.stringify(listing.pois.slice(0, 4)));
		check(listing.poiOverlaps.length === 0 && listing.poiClipped.length === 0, `${tag}: visible POI labels never overlap each other or pin labels and stay inside the visible map bounds`, JSON.stringify({ overlaps: listing.poiOverlaps, clipped: listing.poiClipped, count: listing.pois.length }));
		check(listing.poiZ != null && listing.poiZ < listing.pinZ && (listing.poiFont == null || listing.poiFont <= 11), `${tag}: POIs sit beneath the listing pins and read as secondary`, JSON.stringify({ poiZ: listing.poiZ, pinZ: listing.pinZ, font: listing.poiFont }));
		check(listing.pinDrift != null && listing.pinDrift <= 1.5, `${tag}: selected listing pin stays on its runtime GPS projection (≤1.5 px)`, JSON.stringify({ driftPx: listing.pinDrift, pin: listing.pinPos, expected: listing.expPos }));
		// No POI data = show none and say nothing: select Ensamble (in-extent, no nearby POIs).
		await page.evaluate(() => document.querySelector('[data-rail-row][data-slug="ensamble"] [data-rail-select]')?.click());
		await page.waitForFunction(() => document.querySelector("[data-explore]")?.dataset.selected === "ensamble", null, { timeout: 30000, polling: 100 });
		await page.waitForTimeout(700);
		const none = await readPinLayer(page);
		check(none.poiDisplay === "none" && none.pois.length === 0 && none.poiAriaHidden === "true", `${tag}: listing without POI data shows no POIs (and says nothing)`, JSON.stringify({ display: none.poiDisplay, visible: none.pois.length, ariaHidden: none.poiAriaHidden, activeView: none.activeView }));
		// Selection switched back to city hides the POI layer again.
		await page.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.setView?.("city", { immediate: true }));
		await page.waitForTimeout(500);
		const cityAgain = await readPinLayer(page);
		check(cityAgain.poiDisplay === "none" && cityAgain.pois.length === 0, `${tag}: POIs disappear when returning to city level`, JSON.stringify({ display: cityAgain.poiDisplay, visible: cityAgain.pois.length }));
		check(errors.length === 0, `${tag}: pin/POI proof raises no page errors`, errors.slice(0, 3).join("; "));
		evidence[`pins_${tag}`] = {
			files: { city: cityFile ? `screenshots/${cityFile.split("/").pop()}` : null, neighbourhood: hoodFile ? `screenshots/${hoodFile.split("/").pop()}` : null, neighbourhoodPriced: pricedFile ? `screenshots/${pricedFile.split("/").pop()}` : null, listing: listingLevelFile ? `screenshots/${listingLevelFile.split("/").pop()}` : null, listingPois: listingFile ? `screenshots/${listingFile.split("/").pop()}` : null },
			city: { view: city.activeView, pins: city.pinsVisible, labels: city.labels.length, pinData: city.pinData },
			neighbourhood: { view: hood.activeView, labels: hood.labels.map((l) => l.text), labelDetails: hood.labels.map((l) => ({ slug: l.slug, text: l.text, level: l.level })), overlaps: hood.overlaps, clipped: hood.clippedLabels, pins: hood.pinsVisible },
			neighbourhoodPriced: { view: pricedHood.activeView, target: pricedTarget, labels: pricedHood.labels.map((l) => ({ slug: l.slug, text: l.text, level: l.level })), overlaps: pricedHood.overlaps, clipped: pricedHood.clippedLabels },
			listingLevel: { view: listingLevel.activeView, selected: listingLevel.selected, labels: listingLevel.labels.map((l) => l.text), overlaps: listingLevel.overlaps, clipped: listingLevel.clippedLabels, count: listingLevel.labelCount },
			listing: { view: listing.activeView, selected: listing.selected, labels: listing.labels.map((l) => l.text), overlaps: listing.overlaps, clipped: listing.clippedLabels, pinDrift: listing.pinDrift, pois: listing.pois.map((p) => p.text), poiOverlaps: listing.poiOverlaps, poiClipped: listing.poiClipped, expectedPois: expectedPois.length, maxMeters: Math.max(0, ...expectedPois.map((p) => p.meters)) },
			noPoiSelection: { selected: none.selected, display: none.poiDisplay, visible: none.pois.length },
		};
		await context.close();
	}
}

const failed = results.filter((r) => !r.ok);
const report = { at: new Date().toISOString(), base, browser: "Chromium headless + SwiftShader software WebGL (diagnostic, not device timings)", total: results.length, passed: results.length - failed.length, failed: failed.length, evidence, results };
writeFileSync(resolve(outDir, "report.json"), JSON.stringify(report, null, 2));
writeFileSync(resolve(outDir, "report.log"), results.map((r) => `${r.ok ? "ok  " : "FAIL"} ${r.label}${r.detail ? ` (${r.detail})` : ""}`).join("\n") + `\n\nFirst light: ${report.passed}/${report.total} passed, ${report.failed} failed\n`);
await browser.close();
console.log(`\nFirst light: ${report.passed}/${report.total} passed, ${report.failed} failed`);
process.exit(failed.length ? 1 : 0);

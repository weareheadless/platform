#!/usr/bin/env node
/**
 * Before/after stills for the V4 rooftop archetypes (Riviera Maya).
 *
 *   PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/capture-atlas-roofs-archetypes.mjs \
 *     http://127.0.0.1:4349 before docs/evidence/atlas-roofs-archetypes
 *
 * One page per profile (desktop 1440x900, phone 390x844), eight authored/fixed poses:
 * city, neighbourhood, listing (selected real listing at its listing view), 32 m close,
 * 3600 m wide, a close frame of a composed Tulum condo amenity roof (pool, deck loungers,
 * palapa, planters, parapet), beach palapa umbrellas on the rendered sand strip, and
 * thatched palapa roofs on low buildings in the beach/hotel strip.
 * The package/manifest served by the base URL selects before/after; every pose is the same
 * world-space pose for both runs, so the difference is the roof kit.
 * Software Chromium/SwiftShader only; stills are illustrative, not device timings.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4349").replace(/\/$/, "");
const label = process.argv[3] ?? "round";
const outDir = `${(process.argv[4] ?? "docs/evidence/atlas-roofs-archetypes").replace(/\/$/, "")}/${label}`;
mkdirSync(outDir, { recursive: true });

const PROFILES = [
	{ name: "desktop", width: 1440, height: 900 },
	{ name: "phone", width: 390, height: 844 },
];
const CLOSE = { target: [-185, -290], alt: 32, heading: 70, pitch: -34 };
const WIDE = { target: [-100, -400], alt: 3600, heading: 104, pitch: -32 };
// Free camera poses: (1) composed condo pool-deck roof in central Tulum (building roof at
// ~15.4 m; camera 35.9 m north at 32 m AGL, ray centered on the roof at 16 m); (2) beach
// palapa umbrellas on the rendered sand strip looking along the Tulum hotel shoreline;
// (3) thatched palapa roofs over low hotel-strip buildings looking inland across the sand.
const AMENITY_POSE = { x: -180.8, y: 32, z: -325.237, headingDeg: 180, pitchDeg: -24 };
const BEACH_POSE = { x: 2880, y: 50, z: -1150, headingDeg: 355, pitchDeg: -30 };
const PALAPA_ROOFS_POSE = { x: 2870, y: 60, z: -1130, headingDeg: 340, pitchDeg: -28 };
const poseFromTarget = ({ target, alt, heading, pitch }) => {
	const h = heading * Math.PI / 180, p = pitch * Math.PI / 180;
	const D = alt / Math.tan(-p);
	return { x: +(target[0] - Math.sin(h) * D).toFixed(3), y: alt, z: +(target[1] + Math.cos(h) * D).toFixed(3), headingDeg: heading, pitchDeg: pitch };
};

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const report = { label, base, profiles: {}, closePose: poseFromTarget(CLOSE), widePose: poseFromTarget(WIDE), amenityPose: AMENITY_POSE, beachPose: BEACH_POSE, palapaRoofsPose: PALAPA_ROOFS_POSE, poses: {} };

const settle = async (page, quietMs = 900, maxMs = 120000) => {
	const started = Date.now();
	let last = "", since = Date.now();
	while (Date.now() - started < maxMs) {
		const now = await page.evaluate(() => {
			const cam = document.querySelector(".ce")?.__atlasWorld?.getCamera?.();
			return cam ? JSON.stringify(cam.pose, (k, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v)) : "";
		});
		if (now !== last) { last = now; since = Date.now(); }
		else if (Date.now() - since >= quietMs) return last;
		await page.waitForTimeout(250);
	}
	return last;
};

async function captureProfile(profile) {
	const mobile = profile.name === "phone";
	const context = await browser.newContext({ viewport: { width: profile.width, height: profile.height }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, locale: "en-US", reducedMotion: "reduce" });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
	try {
		await page.goto(`${base}/explore?city=tulum&sort=newest`, { waitUntil: "domcontentloaded", timeout: 120000 });
		await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 180000 });
		await page.evaluate(() => { const w = document.querySelector(".ce")?.__atlasWorld; try { w?.skipOpening?.(); } catch (_) {} });
		await page.waitForFunction(() => {
			const ce = document.querySelector(".ce");
			const st = ce?.__atlasWorld?.getState?.();
			const caps = st?.capabilities;
			return Boolean(st) && (st.status === "ready" || st.status === "complete") && Boolean(caps) && (caps.allLoaded || (caps.totalSectors > 0 && caps.loadedSectors >= caps.totalSectors));
		}, null, { timeout: 240000 });
		await settle(page);

		const meta = await page.evaluate(async () => {
			const ce = document.querySelector(".ce");
			const w = ce.__atlasWorld;
			const st = w.getState();
			const manifest = await (await fetch(`${st.assetBase}sectors.json`)).json();
			const roof = manifest.shared?.roof ?? null;
			return { assetBase: st.assetBase, packageHash: st.packageHash ?? null, baseVersion: st.baseVersion ?? null, roofs: roof ? { schema: roof.schema, version: roof.version, buildId: roof.buildId, claim: roof.claim, counts: roof.counts } : null, rows: document.querySelectorAll("[data-rail-row]").length };
		});
		report.profiles[profile.name] = { viewport: profile, ...meta, errors };
		const shot = async (name, note) => {
			await page.screenshot({ path: `${outDir}/${profile.name}-${name}.png`, timeout: 120000 });
			const live = await page.evaluate(() => {
				const ce = document.querySelector(".ce");
				const w = ce.__atlasWorld;
				const cam = w.getCamera();
				const st = w.getState();
				const r = (sel) => { const n = document.querySelector(sel); if (!n) return null; const b = n.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
				return { pose: cam.pose, activeView: cam.activeView, free: cam.free, selected: ce.dataset.selected ?? null, pin: r("#areaPin"), ring: r("#areaPin .ring"), loadedSectors: st.capabilities?.loadedSectors ?? 0, failedSectors: st.capabilities?.failedSectors ?? [], status: st.status };
			});
			report.poses[`${profile.name}-${name}`] = { note, ...live };
			console.log(`shot ${profile.name}-${name} ${note} ${JSON.stringify({ view: live.activeView, selected: live.selected, loaded: live.loadedSectors, failed: live.failedSectors.length })}`);
		};

		// 1) city and 2) neighbourhood via the app's own view controls.
		await page.evaluate(() => document.querySelector("#view-city")?.click());
		await settle(page);
		await shot("city", "city view");
		await page.evaluate(() => document.querySelector("#view-neighbourhood")?.click());
		await settle(page);
		await shot("neighbourhood", "neighbourhood view");

		// 3) listing: select a real listing from the rail, then its listing view.
		const slug = await page.evaluate(() => {
			const preferred = ["xacte", "sagrad-ha", "hygge"];
			const rows = [...document.querySelectorAll("[data-rail-row]")];
			const pick = rows.find((n) => preferred.includes(n.dataset.slug)) ?? rows[0];
			const link = pick?.querySelector("[data-rail-select]");
			if (link) link.click();
			return pick?.dataset.slug ?? null;
		});
		if (slug) await page.waitForFunction((s) => document.querySelector(".ce")?.dataset.selected === s, slug, { timeout: 60000 }).catch(() => {});
		await settle(page);
		if (!(await page.evaluate(() => document.querySelector(".ce")?.__atlasWorld?.getCamera?.()?.activeView === "listing"))) {
			await page.evaluate(() => { const w = document.querySelector(".ce")?.__atlasWorld; w?.setView?.("listing", { immediate: true, frameSelection: true }); });
			await settle(page);
		}
		report.profiles[profile.name].selectedSlug = slug;
		if (profile.name === "phone") {
			// The phone listing selection opens the 92% detail sheet; Browse at 60% keeps the world
			// strip (and the selected listing ring above it) visible for the roof comparison.
			await page.evaluate(() => document.querySelector('button[data-phone-tab="browse"]')?.click());
			await page.waitForTimeout(700);
			await page.evaluate(() => document.querySelector(".ce")?.__atlasWorld?.setView?.("listing", { immediate: true, frameSelection: true }));
			await settle(page);
		}
		await shot("listing", `listing view (selected ${slug ?? "none"})`);

		// 4) 32 m close and 5) 3600 m wide free poses (no listing selection, no pin/ring).
		if (profile.name === "phone") {
			// Collapse the Browse sheet so the close/wide detail fills the phone stage.
			await page.evaluate(() => document.querySelector("[data-explore-sheet-toggle]")?.click());
			await page.waitForTimeout(300);
		}
		await page.evaluate(() => { const w = document.querySelector(".ce")?.__atlasWorld; w?.select?.(null); });
		await page.evaluate((pose) => {
			const w = document.querySelector(".ce")?.__atlasWorld;
			const cam = w.getCamera();
			w.restoreCamera({ ...cam, pose, activeView: null, free: true, restView: "city" });
		}, report.closePose);
		await settle(page);
		await shot("close-32m", "free pose at 32 m AGL (clamp minimum)");
		await page.evaluate((pose) => {
			const w = document.querySelector(".ce")?.__atlasWorld;
			const cam = w.getCamera();
			w.restoreCamera({ ...cam, pose, activeView: null, free: true, restView: "city" });
		}, report.widePose);
		await settle(page);
		await shot("wide-3600m", "free pose at 3600 m AGL (clamp maximum)");
		for (const [name, pose, note] of [
			["amenity-close", report.amenityPose, "free pose framing a composed condo pool-deck roof at 32 m AGL"],
			["beach-palapas", report.beachPose, "free pose framing beach palapa umbrellas on the rendered sand strip at 50 m AGL"],
			["palapa-roofs", report.palapaRoofsPose, "free pose framing thatched palapa roofs on low hotel-strip buildings at 60 m AGL"],
		]) {
			await page.evaluate((p) => {
				const w = document.querySelector(".ce")?.__atlasWorld;
				const cam = w.getCamera();
				w.restoreCamera({ ...cam, pose: p, activeView: null, free: true, restView: "city" });
			}, pose);
			await settle(page);
			await shot(name, note);
		}

	} finally {
		await context.close().catch(() => {});
	}
}

try {
	for (const profile of PROFILES) {
		let lastError = null;
		for (let attempt = 1; attempt <= 4; attempt++) {
			try {
				await captureProfile(profile);
				lastError = null;
				break;
			} catch (error) {
				lastError = error;
				console.error(`capture retry ${profile.name} attempt ${attempt}: ${String(error?.message || error).split("\n")[0]}`);
				await new Promise((resolve) => setTimeout(resolve, 2500));
			}
		}
		if (lastError) throw lastError;
	}
	writeFileSync(`${outDir}/capture.json`, JSON.stringify(report, null, 2) + "\n");
	console.log(JSON.stringify({ label, outDir, profiles: Object.fromEntries(Object.entries(report.profiles).map(([k, v]) => [k, { assetBase: v.assetBase, packageHash: v.packageHash, roofs: v.roofs, errors: v.errors?.length ?? 0 }])) }, null, 2));
} finally {
	await browser.close();
}

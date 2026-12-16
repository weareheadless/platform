// Run under Xvfb against the released front. No experiment query flags.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const { chromium } = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/")("playwright");
const [, , origin, front, out] = process.argv;
assert(origin && front && out, "supply origin, expected front and output directory");
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
let failures = 0;
try {
	for (const [locale, phone] of [["en", false], ["es", true], ["en", true], ["es", false]]) {
		const name = `${locale}-${phone ? "phone" : "desktop"}`;
		const page = await browser.newPage({
			viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
			isMobile: phone, hasTouch: phone, reducedMotion: "reduce",
		});
		const errors = [], assets = [], stages = [];
		page.on("pageerror", e => errors.push(String(e)));
		page.on("response", r => {
			const path = new URL(r.url()).pathname;
			if (path.includes("atlas-world-preview") || r.status() >= 400) errors.push(`${r.status()} ${path}`);
			if (path.includes("/atlas-world/")) assets.push([path, r.status(), r.headers()["content-type"]]);
		});
		const snapshot = async depth => {
			const start = Date.now();
			await page.waitForFunction(() => window.__atlasMap?.world?.shared?.stats()?.onAddCount > 0,
				null, { timeout: 360000 });
			const openingMs = Date.now() - start;
			await page.waitForFunction(d => {
				const m = window.__atlasMap, a = m?.atmosphere?.stats?.();
				return document.querySelector(`[data-focus-panel][data-focus-depth="${d}"]`) &&
					m?.world?.shared?.isReady() && m.world.mode === "shared" && a?.hasWaterTex && a?.hasSkyTex &&
					!m.raw.isMoving() && !m.descending && m.world.shared.stats().triangles > 0;
			}, depth, { timeout: 240000 });
			const state = await page.evaluate(() => ({
				world: window.__atlasMap.world.shared.stats(), sea: window.__atlasMap.atmosphere.stats(),
				trees: window.__atlasMap.trees.stats(),
				overflow: document.documentElement.scrollWidth - innerWidth,
			}));
			stages.push({ depth, openingMs, sceneMs: Date.now() - start - openingMs, ...state });
			assert.equal(state.world.coarseTreesDisabled, false);
			await page.screenshot({ path: `${out}/${name}-${depth}.jpg`, quality: 90, timeout: 120000 });
			assert(state.overflow <= 1);
			console.log(name, depth, state.world.triangles, "triangles");
		};
		try {
			const entry = `${origin}${locale === "es" ? "/es" : ""}/explore`;
			const res = await page.goto(entry, { waitUntil: "domcontentloaded", timeout: 90000 });
			assert.equal(res.headers()["x-wh-front"], front);
			const panel = page.locator("[data-focus-panel]");
			await panel.locator('a.cf__entry-link[data-entry-name="Tulum"]').first().click();
			await snapshot("city");
			await panel.locator('a.cf__entry-link[data-entry-name="Aldea Zama"]').first().click();
			await snapshot("neighbourhood");
			await panel.locator('a.cf__home-link[href*="dev=muwan"]').first().click();
			await snapshot("home");
			for (const family of ["sea-water", "sky-cloud", "facade-modular", "roofscape-modular", "canopy-cutout"]) {
				assert(assets.some(([path, status, type]) => path.includes(family) && status === 200 && type?.includes("image/webp")), family);
			}
			assert.deepEqual(errors, []);
		} catch (e) {
			failures++;
			console.error(name, String(e).slice(0, 500), errors.slice(0, 5));
			await page.screenshot({ path: `${out}/${name}-failure.jpg` }).catch(() => {});
			stages.push(await page.evaluate(() => ({
				url: location.href, depth: document.querySelector("[data-focus-panel]")?.dataset.focusDepth,
				world: window.__atlasMap?.world?.shared?.stats(), sea: window.__atlasMap?.atmosphere?.stats?.(),
			})).catch(() => null));
		} finally {
			writeFileSync(`${out}/${name}.json`, JSON.stringify({ errors, assets, stages }, null, 2));
			await page.close();
		}
	}
} finally {
	await browser.close();
}
process.exitCode = failures ? 1 : 0;

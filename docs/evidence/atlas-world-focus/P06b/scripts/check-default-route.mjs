#!/usr/bin/env node
/**
 * P06b default-route isolation check.
 *
 *   xvfb-run -a node docs/evidence/atlas-world-focus/P06b/scripts/check-default-route.mjs
 *
 * 1. Dev SSR documents for the four default routes must be byte-identical to the P03 baseline.
 * 2. A headed Chromium default-route visit must not request any P06b kit (`/atlas-world/...`),
 *    world materials/kit-manifest module, builder, fixture or P06b evidence asset, and must keep
 *    the normal workspace with no world-preview hooks.
 * Writes docs/evidence/atlas-world-focus/P06b/checks/default-route-check.json.
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const base = (process.env.ATLAS_BASE ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const outPath = path.join(ROOT, "docs/evidence/atlas-world-focus/P06b/checks/default-route-check.json");
mkdirSync(path.dirname(outPath), { recursive: true });
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const baseline = [
	["/explore", "43d3065357dda6989d45fe2dcf3f3fc52d23fd3b9a261655f329228adceb7f0a", 128792],
	["/explore?city=tulum", "f582da87af625253d1315e97425df7155c6036895c2a5756875d8e7a1ff8fd0d", 681357],
	["/explore?city=tulum&hood=aldea%20zama", "9fd62595d0caa20cb56e04abdffdda10a40959e1781de3a5d9bea59acb3db82a", 291544],
	["/explore?city=tulum&hood=aldea%20zama&dev=muwan", "c2b38dac0a3de14257e362ad7dbd996df4d2bb199601047c051b730b143459bc", 295197],
];
const ssr = [];
for (const [route, expected, expectedBytes] of baseline) {
	const res = await fetch(`${base}${route}`);
	const buf = Buffer.from(await res.arrayBuffer());
	const digest = sha(buf);
	const row = { route, status: res.status, sha256: digest, bytes: buf.length, p03BaselineSha256: expected, identical: digest === expected && buf.length === expectedBytes };
	ssr.push(row);
	console.log(`${row.identical ? "IDENTICAL" : "DIFFERENT"} ${route} sha256=${digest} bytes=${buf.length}`);
}
const ssrAllIdentical = ssr.every((r) => r.status === 200 && r.identical);

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
let browserResult;
try {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
	await context.route("**/*.pmtiles", (route) => route.abort());
	const page = await context.newPage();
	const requests = [];
	const responses = [];
	const consoleErrors = [];
	page.on("request", (req) => requests.push(req.url()));
	page.on("response", (res) => { if (res.status() >= 400) responses.push({ url: res.url(), status: res.status() }); });
	page.on("pageerror", (e) => consoleErrors.push(String(e.message)));
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&dev=muwan`, { waitUntil: "domcontentloaded", timeout: 120000 });
	await page.waitForTimeout(2500);
	const observed = await page.evaluate(() => {
		const root = document.querySelector("[data-workspace]");
		const visible = (el) => Boolean(el) && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden" && el.getBoundingClientRect().width > 0;
		return {
			hasWorkspace: Boolean(root),
			railVisible: visible(document.querySelector(".cw__rail")),
			contextVisible: visible(document.querySelector(".cw__context")),
			h1: document.querySelector("h1")?.textContent?.trim() ?? "",
			hasWorldPreview: Boolean(window.__worldPreview || window.__matPreview || document.querySelector("#gl") || document.querySelector("[data-atlas-world]")),
		};
	});
	const forbidden = requests.filter((url) => /\/atlas-world\/[0-9a-f]{12}\/|world\/materials|world\/kit-manifest|kit-manifest\.ts|materials\.ts|atlas-world-kit-p06b|P06b\/|p06b-|seam-block-real|gable\.json|world-builder|mesh\.ts|fixture\.ts|\.glb(\?|$)|\.gltf(\?|$)|\.wasm(\?|$)/i.test(url));
	browserResult = {
		route: "/explore?city=tulum&hood=aldea%20zama&dev=muwan",
		requestCount: requests.length,
		requests: [...new Set(requests)].sort(),
		errorResponses: responses,
		consoleErrors,
		forbiddenWorldRequests: forbidden,
		observed,
		ok: forbidden.length === 0 && responses.length === 0 && consoleErrors.length === 0 && observed.hasWorkspace && observed.railVisible && observed.contextVisible && observed.h1.includes("Tulum") && !observed.hasWorldPreview,
	};
	await context.close();
} finally {
	await browser.close().catch(() => {});
}

const manifest = {
	schema: "atlas-world-focus/P06b/default-route-check/1",
	generatedUtc: new Date().toISOString(),
	command: "xvfb-run -a node docs/evidence/atlas-world-focus/P06b/scripts/check-default-route.mjs",
	base,
	ssr,
	ssrAllIdentical,
	browser: { version: browser.version(), ...browserResult },
	pass: ssrAllIdentical && browserResult.ok,
};
writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`browser default route: requests=${browserResult.requestCount} forbidden=${browserResult.forbiddenWorldRequests.length} errorResponses=${browserResult.errorResponses.length} workspace=${browserResult.observed.hasWorkspace} worldPreview=${browserResult.observed.hasWorldPreview}`);
console.log(`default-route-check pass=${manifest.pass}`);
if (!manifest.pass) process.exitCode = 1;

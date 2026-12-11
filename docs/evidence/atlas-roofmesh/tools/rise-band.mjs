import { createRequire } from "node:module";
const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const base = "http://127.0.0.1:4341";
const out = "/home/admin/atlas-live-check/roofmesh-app/stills";
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
await page.waitForFunction(() => { const a = window.__atlasMap; return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving(); }, null, { timeout: 180000 });
await page.addStyleTag({ content: ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}" });
const shots = [];
for (const z of [13.4, 13.6, 13.8, 13.95]) {
	await page.evaluate(({ z }) => window.__atlasMap.raw.jumpTo({ center: [-87.4636, 20.2116], zoom: z, pitch: 50, bearing: 0 }), { z });
	await page.waitForTimeout(4000);
	await page.screenshot({ path: `${out}/z${z}-on.png` });
	await page.evaluate(() => window.__atlasMap.roofmesh.setVisible(false));
	await page.waitForTimeout(1200);
	await page.screenshot({ path: `${out}/z${z}-off.png` });
	await page.evaluate(() => window.__atlasMap.roofmesh.setVisible(true));
	await page.waitForTimeout(800);
	shots.push(z);
}
// 2x crop pairs around the town centre
for (const z of shots) {
	const box = { left: 500, top: 320, width: 460, height: 320 };
	const a = await sharp(`${out}/z${z}-on.png`).extract(box).resize(920, 640, { kernel: "nearest" }).toBuffer();
	const b = await sharp(`${out}/z${z}-off.png`).extract(box).resize(920, 640, { kernel: "nearest" }).toBuffer();
	await sharp({ create: { width: 1840, height: 640, channels: 3, background: "#000" } }).composite([{ input: a, left: 0, top: 0 }, { input: b, left: 920, top: 0 }]).png().toFile(`${out}/z${z}-crop.png`);
}
console.log("ok", shots.join(","));
await browser.close();

#!/usr/bin/env node
/**
 * The mesh's own fetch for one view at each zoom, from a fresh page, measured on the wire.
 *
 *   xvfb-run -a node bytes-zoom.mjs [base]
 *
 * A fresh context opens the landing pose and settles; the wire counter is then reset and the
 * camera jumps to the pose, so the number below is that pose's own bytes and tile count.
 */
import { createRequire } from "node:module";
import { writeFileSync, readFileSync } from "node:fs";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4341").replace(/\/$/, "");
const out = "/home/admin/atlas-live-check/roofmesh-app";
const TULUM = [-87.4636, 20.2116];
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"] });

const settleMesh = async (page) => {
	let last = -1, stable = 0;
	for (let i = 0; i < 60; i++) {
		await page.waitForTimeout(300);
		const s = await page.evaluate(() => window.__atlasMap?.roofmesh?.stats?.() ?? null);
		const v = s ? s.bytes + s.fetched + s.failures : -1;
		stable = v === last ? stable + 1 : 0;
		last = v;
		if (stable >= 3 && s && s.drawn > 0) return s;
	}
	return page.evaluate(() => window.__atlasMap?.roofmesh?.stats?.() ?? null);
};

const rows = [];
for (const [zoom, pitch] of [[13, 50], [14, 50], [15, 52], [16.3, 60], [17.5, 55]]) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	await cdp.send("Network.enable");
	const urls = new Map();
	let wire = 0, ranges = 0, statuses = [];
	cdp.on("Network.requestWillBeSent", (e) => urls.set(e.requestId, e.request.url));
	cdp.on("Network.loadingFinished", (e) => {
		if (!(urls.get(e.requestId) ?? "").includes("roofmesh.bin")) return;
		wire += e.encodedDataLength;
		ranges += 1;
	});
	cdp.on("Network.responseReceived", (e) => {
		if ((e.response.url ?? "").includes("roofmesh.bin")) statuses.push(e.response.status);
	});
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
	await page.waitForFunction(
		() => { const a = window.__atlasMap; return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving(); },
		null,
		{ timeout: 180000 },
	);
	await settleMesh(page);
	const before = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
	wire = 0; ranges = 0; statuses = [];
	await page.evaluate(({ c, z, p }) => window.__atlasMap.raw.jumpTo({ center: c, zoom: z, pitch: p, bearing: 0 }), { c: TULUM, z: zoom, p: pitch });
	await page.waitForTimeout(800);
	const after = await settleMesh(page);
	const row = {
		zoom, pitch,
		tileZoom: zoom >= 14.6 ? 15 : zoom >= 13.6 ? 14 : 13,
		baseline: before, stats: after,
		pose: { wireBytes: wire, requests: ranges, statuses: [...new Set(statuses)], bytes: after.bytes - before.bytes, fetched: after.fetched - before.fetched },
		draws: after.draws, triangles: after.triangles, visible: after.visible,
	};
	rows.push(row);
	console.log(`z${zoom}: tz${row.tileZoom} visible ${after.visible} draws ${after.draws} tris ${after.triangles} | pose wire ${wire} B in ${ranges} requests, statuses ${[...new Set(statuses)]}, layer delta ${row.pose.bytes} B/${row.pose.fetched} tiles`);
	await context.close();
}

const buf = readFileSync("/home/admin/costa-atlas-spikes/roofmesh/out/roofmesh.bin");
const count = buf.readUInt32LE(8), io = buf.readUInt32LE(12);
const byZ = {};
for (let i = 0; i < count; i++) {
	const o = io + i * 48;
	const z = buf[o], len = buf.readUInt32LE(o + 16), tris = buf.readUInt32LE(o + 24);
	(byZ[z] ??= { tris: [], bytes: [] }).tris.push(tris);
	byZ[z].bytes.push(len);
}
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * (a.length - 1)))];
const container = {};
for (const [z, v] of Object.entries(byZ)) {
	container[z] = { tiles: v.tris.length, trisP50: pct(v.tris, 0.5), trisP95: pct(v.tris, 0.95), trisMax: Math.max(...v.tris), bytesP50: pct(v.bytes, 0.5), bytesP95: pct(v.bytes, 0.95), bytesMax: Math.max(...v.bytes) };
}
console.log("container", JSON.stringify(container, null, 1));
writeFileSync(`${out}/bytes-zoom.json`, `${JSON.stringify({ base, rows, container }, null, 1)}\n`);
await browser.close();

/**
 * Browse + Compare acceptance suite (docs/design/browse-compare.md).
 *
 * Covers the owner-approved rail/tray/compare sheet at 1440×900 and the tabbed
 * Browse/Detail/Compare sheet at 390×844 on the real Astro build, plus URL/history,
 * outside-world honesty, reduced motion, ES strings, type floor and local-sink enquiry.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4393").replace(/\/$/, "");
const shotsArg = process.argv.find((arg) => arg.startsWith("--shots="));
const shotsDir = shotsArg ? shotsArg.slice(8) : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
const reportArg = process.argv.find((arg) => arg.startsWith("--report="));
const reportPath = reportArg ? reportArg.slice(9) : null;

const results = [];
const evidence = {};
const check = (ok, label, detail = "") => {
	results.push({ ok: Boolean(ok), label, detail: String(detail) });
	if (!ok) console.log(`FAIL ${label}${detail ? ` (${detail})` : ""}`);
};

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const PICK_SLUGS = ["hygge", "mayan-view", "404-tulum", "sands-tulum"];

const waitWorld = async (page) => {
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.classList.contains("is-world-live"), null, { timeout: 120000 });
	await page.waitForFunction(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return st && (st.status === "ready" || st.status === "complete");
	}, null, { timeout: 120000 }).catch(() => {});
	await page.waitForTimeout(900);
};
// Same completion signal as verify-atlas-w3-opening's DONE predicate: the runtime's opening
// controller has ended (or is absent) and the world is ready/complete. The R3 hold is capped at
// 15 s; allow 60 s before declaring a timeout.
const OPENING_DONE_TIMEOUT_MS = 60000;
const waitOpeningDone = async (page) => {
	await page.waitForFunction(() => {
		const w = document.querySelector("[data-explore]")?.__atlasWorld;
		const op = w?.getOpening?.();
		const st = w?.getState?.();
		return Boolean(w) && (!op || op.active === false) && (st?.status === "ready" || st?.status === "complete");
	}, null, { timeout: OPENING_DONE_TIMEOUT_MS, polling: 100 });
	await page.waitForFunction(() => document.querySelector("#openingPins")?.classList.contains("is-rest"), null, { timeout: OPENING_DONE_TIMEOUT_MS, polling: 100 });
};
const settleCamera = async (page, quietMs = 450, maxMs = 12000) => {
	const started = Date.now();
	let last = "";
	let since = Date.now();
	while (Date.now() - started < maxMs) {
		const now = await page.evaluate(() => {
			const cam = document.querySelector("[data-explore]")?.__atlasWorld?.getCamera?.();
			return cam ? JSON.stringify(cam.pose, (k, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v)) : "";
		});
		if (now !== last) { last = now; since = Date.now(); }
		else if (Date.now() - since >= quietMs) return true;
		await page.waitForTimeout(150);
	}
	return false;
};
const shot = async (page, name) => {
	if (!shotsDir) return null;
	const file = join(shotsDir, `${name}.png`);
	await page.screenshot({ path: file, type: "png", timeout: 120000, animations: "disabled" });
	return file;
};
const belowFloor = (page) => page.evaluate(() => {
	const out = [];
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	while (walker.nextNode()) {
		const node = walker.currentNode;
		const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
		if (!text) continue;
		const el = node.parentElement;
		if (!el || el.closest("script,style,noscript")) continue;
		const cs = getComputedStyle(el);
		if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
		if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) continue;
		const er = el.getBoundingClientRect();
		if (er.width < 2 || er.height < 2) continue;
		const range = document.createRange();
		range.selectNodeContents(node);
		const rr = range.getBoundingClientRect();
		if (rr.width < 1 || rr.height < 1) continue;
		const fs = parseFloat(cs.fontSize);
		if (fs < 9.95) out.push({ text: text.slice(0, 48), fs, tag: el.tagName, cls: String(el.className).slice(0, 70) });
	}
	return out;
});
const worldProjection = (page, slugs) => page.evaluate((slugs) => {
	const ce = document.querySelector("[data-explore]");
	const world = ce.__atlasWorld;
	const payload = JSON.parse(ce.querySelector("[data-explore-payload]").textContent);
	const frame = world.coordinateFrame();
	const canvas = ce.querySelector("canvas#c") ?? ce.querySelector("canvas");
	const cr = canvas.getBoundingClientRect();
	const out = {};
	const selected = world.getState?.().selection?.slug ?? null;
	for (const slug of slugs) {
		const home = payload.homes[slug] ?? payload.compareHomes[slug];
		if (!home || home.lat === null || home.lng === null) { out[slug] = null; continue; }
		const x = (home.lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon;
		const z = -(home.lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat;
		// Visible pins sit at the runtime's anchor height: scene pins 0.2 m, the selected pin 0.5 m.
		const height = selected === slug ? 0.5 : 0.2;
		const pt = world.projectGround(x, z, height);
		out[slug] = pt ? { x: cr.left + pt.x, y: cr.top + pt.y, behind: pt.behind, height } : null;
	}
	return { canvas: { left: cr.left, top: cr.top, width: cr.width, height: cr.height }, points: out };
}, slugs);
// ---------------------------------------------------------------- pin projection probe
// Installed in every page of the pin sweeps: reads the centre of every visible pin surface
// (runtime scene pins including numbered picks, the anchored selection pin, the leader rim
// and the compare bus lines) and compares it with the runtime's own projection of the same
// listing anchor, on the current rendered camera. Any duplicate page overlay pin is recorded.
function pinProbeInit() {
	window.__pinProbe = function () {
		const ce = document.querySelector("[data-explore]");
		if (!ce || !ce.classList.contains("is-world-live")) return { ok: false, reason: "no live world" };
		const world = ce.__atlasWorld;
		const frame = world && world.coordinateFrame ? world.coordinateFrame() : null;
		const payloadNode = ce.querySelector("[data-explore-payload]");
		const canvas = ce.querySelector("canvas#c") ?? ce.querySelector("canvas");
		if (!world || !frame || !payloadNode || !canvas) return { ok: false, reason: "no world handle" };
		const payload = JSON.parse(payloadNode.textContent);
		const cr = canvas.getBoundingClientRect();
		const ceRect = ce.getBoundingClientRect();
		const state = world.getState?.() ?? null;
		const sel = state?.selection?.slug ?? null;
		const anchorOf = (slug) => {
			const h = payload.homes[slug] ?? payload.compareHomes[slug];
			if (!h || h.lat === null || h.lng === null) return null;
			return { x: (h.lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon, z: -(h.lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat };
		};
		const expOf = (slug, height) => {
			const a = anchorOf(slug);
			if (!a) return null;
			const q = world.projectGround(a.x, a.z, height);
			return q ? { x: cr.left + q.x, y: cr.top + q.y, behind: !!q.behind } : null;
		};
		const score = (cx, cy, slug, height) => {
			const e = expOf(slug, height);
			const err = !e ? 9999 : e.behind ? 9999 : Math.hypot(cx - e.x, cy - e.y);
			return { expected: e || null, err };
		};
		const pins = [];
		const recordPin = (kind, slug, cx, cy, height, extra = {}) => {
			const { expected, err } = score(cx, cy, slug, height);
			pins.push({ kind, slug, height, x: cx, y: cy, expected, err, ...extra });
		};
		const layer = document.querySelector("#openingPins");
		if (layer && layer.classList.contains("show")) {
			const rest = layer.classList.contains("is-rest");
			for (const el of layer.querySelectorAll(".aw4-pin[data-slug]")) {
				const cs = getComputedStyle(el);
				if (el.style.visibility === "hidden" || cs.visibility === "hidden" || Number(el.style.opacity || "0") <= 0.05) continue;
				const slug = el.dataset.slug;
				const isSel = el.classList.contains("is-selected");
				// Runtime anchor height: a resting selected pin sits at 0.5 m (selected anchor);
				// every scene pin, including numbered compare picks, sits at 0.2 m.
				const height = rest && isSel ? 0.5 : 0.2;
				let box = null;
				if (el.classList.contains("is-pick")) {
					const num = el.querySelector(".aw4-pin-num");
					if (num) { const r = num.getBoundingClientRect(); if (r.width > 0) box = r; }
				}
				if (!box) {
					const dot = el.querySelector(".aw4-pin-dot");
					if (dot) { const r = dot.getBoundingClientRect(); if (r.width > 0) box = r; }
				}
				if (!box) box = el.getBoundingClientRect();
				recordPin("native", slug, box.left + box.width / 2, box.top + box.height / 2, height, {
					pick: el.dataset.pick ?? null,
					selected: isSel,
					hot: el.classList.contains("is-hot"),
				});
			}
		}
		const area = document.querySelector("#areaPin");
		const areaSlug = sel ?? ce.dataset.selected ?? null;
		if (area && areaSlug) {
			const acs = getComputedStyle(area);
			const ring = area.querySelector(".ring");
			const r = ring ? ring.getBoundingClientRect() : null;
			if (acs.visibility !== "hidden" && Number(acs.opacity) > 0.05 && r && r.width > 2) {
				recordPin("selected", areaSlug, r.left + r.width / 2, r.top + r.height / 2, 0.5);
			}
		}
		// A duplicate page-drawn pin layer over a live world is against the one-pin-system rule.
		const domOverlay = [];
		for (const el of ce.querySelectorAll("[data-compare-pins] .pin")) {
			const cs = getComputedStyle(el);
			const b = el.getBoundingClientRect();
			if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) <= 0.05 || b.width < 2) continue;
			const slug = el.dataset.slug;
			const height = sel === slug ? 0.5 : 0.2;
			const { expected, err } = score(b.left + b.width / 2, b.top + b.height / 2, slug, height);
			domOverlay.push({ kind: "overlay", slug, height, x: b.left + b.width / 2, y: b.top + b.height / 2, expected, err });
		}
		let leader = null;
		const svg = document.querySelector(".ce__leader");
		if (svg && sel) {
			const lstate = svg.getAttribute("data-leader") || "none";
			if (lstate === "on") {
				const g = svg.querySelector("g[data-leader-id]");
				const raw = (g?.getAttribute("data-leader-points") || "").trim().split(/\s+/).filter(Boolean).map((t) => t.split(",").map(Number));
				const ringEl = document.querySelector("#areaPin .ring");
				const radius = ringEl ? Math.round(ringEl.getBoundingClientRect().width / 2) : 14;
				const e = expOf(sel, 0.5);
				if (raw.length >= 2 && e && !e.behind) {
					const sx = ceRect.left + raw[0][0], sy = ceRect.top + raw[0][1];
					const dist = Math.hypot(sx - e.x, sy - e.y);
					leader = { state: lstate, slug: sel, dist, radius, rimErr: Math.abs(dist - radius), x: sx, y: sy, expected: e };
				} else leader = { state: lstate, slug: sel, rimErr: 9999 };
			} else leader = { state: lstate, slug: sel };
		}
		const bus = [];
		const stage = ce.querySelector(".ce__stage")?.getBoundingClientRect();
		if (stage) for (const line of ce.querySelectorAll("[data-compare-bus] polyline")) {
			const slug = line.dataset.compareBusLine;
			const raw = (line.getAttribute("points") || "").trim().split(/\s+/).filter(Boolean).map((t) => t.split(",").map(Number));
			if (raw.length >= 2) {
				const sx = stage.left + raw[0][0], sy = stage.top + raw[0][1];
				const { expected, err } = score(sx, sy, slug, 0.2);
				bus.push({ kind: "bus", slug, x: sx, y: sy, expected, err, orth: Math.abs(raw[1][0] - raw[0][0]) <= 0.6 });
			}
		}
		const allErrs = [...pins, ...domOverlay, ...bus].map((p) => p.err).filter((v) => typeof v === "number");
		return {
			ok: true, pose: world.getCamera().pose, sel, pins, domOverlay, leader, bus,
			maxErr: allErrs.length ? Math.max(...allErrs) : 0, count: pins.length,
			domComparePins: ce.querySelectorAll("[data-compare-pins] .pin").length,
			pickMarks: layer ? layer.querySelectorAll(".aw4-pin.is-pick[data-slug]").length : 0,
			rest: layer ? layer.classList.contains("is-rest") : false,
			compare: ce.dataset.compare, tab: ce.dataset.phoneTab,
		};
	};
}
const MAX_PIN_ERR = 1.5;
const pinProbe = (page) => page.evaluate(() => window.__pinProbe ? window.__pinProbe() : { ok: false, reason: "no probe" });
const frameTick = (page) => page.evaluate(() => {
	if (window.__sweepRaf) {
		// Input handlers already updated the runtime pose; re-apply the same pose synchronously
		// through the runtime's own applyPose path so pins/bus/leader update for this frame
		// without spending a software-GL render on the unchanged scene.
		const world = document.querySelector("[data-explore]")?.__atlasWorld;
		const cam = world && world.getCamera ? world.getCamera() : null;
		if (world && cam && world.restoreCamera) world.restoreCamera(cam);
		return 0;
	}
	return new Promise((r) => requestAnimationFrame(() => r()));
});
// Controlled animation clock for the pin sweeps: runs the runtime's own scheduled frame callback
// synchronously (the same technique as the motion test) so software-GL frame pacing cannot make
// the 32–3600 m gesture sweep take minutes. Input events still drive the runtime camera.
const pauseRaf = (page) => page.evaluate(async () => {
	if (window.__sweepRaf) return;
	const real = window.requestAnimationFrame.bind(window);
	window.__sweepRaf = { real, q: [], id: 0 };
	window.requestAnimationFrame = (cb) => { window.__sweepRaf.q.push(cb); return ++window.__sweepRaf.id; };
	await new Promise((resolve) => real(() => resolve()));
});
const settleSweep = async (page) => {
	await frameTick(page);
	await frameTick(page);
};
const visiblePinSlug = (page) => page.evaluate(() => {
	const el = [...document.querySelectorAll("#openingPins.is-rest .aw4-pin[data-slug]")].find((e) => e.style.visibility !== "hidden" && Number(e.style.opacity || "0") > 0.05);
	return el ? el.dataset.slug : null;
});
const worldPose = (page) => page.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.getCamera().pose);
const newSweepBucket = (label) => ({
	label, frames: 0, missing: 0, visible: 0, minPins: Infinity, maxPins: 0, maxErr: 0, domOverlay: 0,
	picksMax: 0, busSamples: 0, busMaxErr: 0, busMaxCount: 0, busBadOrth: false,
	leaderSamples: 0, leaderMaxRimErr: 0, leaderStates: {},
	minY: Infinity, maxY: -Infinity, worst: null, fails: [],
});
const addSweepProbe = (b, step, d) => {
	if (!d || !d.ok) { b.missing += 1; if (b.fails.length < 3) b.fails.push({ step, reason: d?.reason ?? "probe failed" }); return; }
	b.frames += 1;
	b.visible += d.count;
	b.minPins = Math.min(b.minPins, d.count);
	b.maxPins = Math.max(b.maxPins, d.count);
	b.maxErr = Math.max(b.maxErr, d.maxErr || 0);
	b.domOverlay = Math.max(b.domOverlay, d.domOverlay.length);
	b.picksMax = Math.max(b.picksMax, d.pickMarks ?? d.pins.filter((p) => p.pick !== null && p.pick !== undefined && p.pick !== "").length);
	const y = d.pose?.y;
	if (Number.isFinite(y)) { b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y); }
	if (d.leader) {
		const st = d.leader.state || "none";
		b.leaderStates[st] = (b.leaderStates[st] || 0) + 1;
		if (st === "on") {
			b.leaderSamples += 1;
			b.leaderMaxRimErr = Math.max(b.leaderMaxRimErr, d.leader.rimErr ?? 9999);
		}
	}
	for (const line of d.bus) {
		b.busSamples += 1;
		b.busMaxErr = Math.max(b.busMaxErr, line.err ?? 9999);
		b.busBadOrth = b.busBadOrth || !line.orth;
	}
	b.busMaxCount = Math.max(b.busMaxCount, d.bus.length);
	const all = [
		...d.pins.map((p) => ({ kind: p.kind, slug: p.slug, err: p.err, height: p.height })),
		...d.domOverlay.map((p) => ({ kind: "overlay", slug: p.slug, err: p.err })),
		...d.bus.map((p) => ({ kind: "bus", slug: p.slug, err: p.err })),
	];
	for (const p of all) if (Number.isFinite(p.err) && p.err > (b.worst?.err ?? -1)) b.worst = { step, ...p };
	if (b.maxErr > MAX_PIN_ERR && b.fails.length < 3) b.fails.push({ step, maxErr: Math.round(b.maxErr * 100) / 100, worst: b.worst });
};
const finishSweepBucket = (b) => {
	const out = { ...b };
	out.maxErr = Math.round(b.maxErr * 100) / 100;
	out.busMaxErr = Math.round(b.busMaxErr * 100) / 100;
	out.leaderMaxRimErr = Math.round(b.leaderMaxRimErr * 100) / 100;
	out.visible = b.visible;
	out.minPins = Number.isFinite(b.minPins) ? b.minPins : null;
	out.minY = Number.isFinite(b.minY) ? Math.round(b.minY * 10) / 10 : null;
	out.maxY = Number.isFinite(b.maxY) ? Math.round(b.maxY * 10) / 10 : null;
	if (out.worst) out.worst = { step: out.worst.step, kind: out.worst.kind, slug: out.worst.slug, height: out.worst.height ?? null, err: Math.round((out.worst.err ?? 0) * 100) / 100 };
	out.fails = out.fails.slice(0, 3).map((f) => ({ step: f.step, maxErr: f.maxErr ?? null, reason: f.reason ?? null, worst: f.worst ? { kind: f.worst.kind, slug: f.worst.slug, err: Math.round((f.worst.err ?? 0) * 100) / 100 } : null }));
	return out;
};
const assertSweep = (label, rawBucket, opts = {}) => {
	const b = finishSweepBucket(rawBucket);
	let ok = b.missing === 0 && b.frames > 0 && b.visible > 0 && b.maxErr <= MAX_PIN_ERR && b.domOverlay === 0;
	if (opts.picks !== undefined) ok = ok && b.picksMax >= opts.picks;
	if (opts.leader) ok = ok && b.leaderSamples > 0 && b.leaderMaxRimErr <= MAX_PIN_ERR;
	if (opts.bus) ok = ok && b.busSamples > 0 && b.busMaxErr <= MAX_PIN_ERR && !b.busBadOrth && (opts.busCount === undefined || b.busMaxCount >= opts.busCount);
	if (opts.range) ok = ok && b.minY !== null && b.maxY !== null && b.minY <= 33 && b.maxY >= 3599;
	check(ok, label, JSON.stringify({ frames: b.frames, missing: b.missing, visible: b.visible, maxErr: b.maxErr, domOverlay: b.domOverlay, picksMax: b.picksMax, leaderSamples: b.leaderSamples, leaderMaxRimErr: b.leaderMaxRimErr, busSamples: b.busSamples, busMaxErr: b.busMaxErr, busMaxCount: b.busMaxCount, minY: b.minY, maxY: b.maxY, worst: b.worst, fails: b.fails }));
	return b;
};
// Screen point over an anchor's ground point (or a safe open-world/strip point) so zooming keeps
// at least one real listing in view through the whole 32–3600 m range.
const sweepPoint = (page, preferSlug, requireCanvas = false, slot = 0) => page.evaluate(({ preferSlug, requireCanvas, slot }) => {
	const ce = document.querySelector("[data-explore]");
	const world = ce.__atlasWorld;
	const payload = JSON.parse(ce.querySelector("[data-explore-payload]").textContent);
	const frame = world.coordinateFrame();
	const canvas = ce.querySelector("canvas#c") ?? ce.querySelector("canvas");
	const cr = canvas.getBoundingClientRect();
	const stage = ce.querySelector(".ce__stage").getBoundingClientRect();
	const subject = ce.querySelector(".ce__subject");
	const side = ce.querySelector("[data-explore-side]");
	const sheet = ce.querySelector("[data-compare-sheet]");
	const head = ce.querySelector(".ce__phone-head");
	const vis = (el) => Boolean(el && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden");
	let left = stage.left, right = stage.right, top = stage.top, bottom = stage.bottom;
	if (innerWidth >= 1024) {
		if (vis(subject)) left = Math.max(left, subject.getBoundingClientRect().right);
		if (vis(side)) right = Math.min(right, side.getBoundingClientRect().left);
		if (ce.dataset.compare === "open" && vis(sheet)) bottom = Math.min(bottom, sheet.getBoundingClientRect().top);
	} else {
		if (vis(head) && head.getBoundingClientRect().height) bottom = Math.min(bottom, head.getBoundingClientRect().top);
	}
	const clamp = (x, y) => ({ x: Math.max(left + 16, Math.min(right - 16, x)), y: Math.max(top + 16, Math.min(bottom - 16, y)) });
	const isCanvas = (x, y) => {
		if (!requireCanvas) return true;
		const hit = document.elementFromPoint(x, y);
		return hit === canvas;
	};
	const candidates = [];
	if (preferSlug) {
		const h = payload.homes[preferSlug] ?? payload.compareHomes?.[preferSlug];
		if (h && h.lat !== null && h.lng !== null) {
			const ax = (h.lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon;
			const az = -(h.lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat;
			const q = world.projectGround(ax, az, 0);
			if (q && !q.behind) {
				const x = cr.left + q.x, y = cr.top + q.y;
				if (x >= left + 20 && x <= right - 20 && y >= top + 20 && y <= bottom - 20) {
					// Offset clear of the 26px pin hit target when a real mouse event must reach the canvas.
					for (const [ox, oy] of [[0, 0], [22, 0], [-22, 0], [0, 22], [0, -22], [30, 20], [-30, 20], [30, -20], [-30, -20]]) {
						const px = Math.max(left + 16, Math.min(right - 16, x + ox));
						const py = Math.max(top + 16, Math.min(bottom - 16, y + oy));
						if (isCanvas(px, py)) candidates.push({ x: px, y: py, anchor: preferSlug });
					}
					if (isCanvas(x, y)) candidates.unshift({ x, y, anchor: preferSlug });
				}
			}
		}
	}
	for (const el of ce.querySelectorAll("#openingPins .aw4-pin[data-slug]")) {
		if (el.style.visibility === "hidden" || Number(el.style.opacity || "0") <= 0.05) continue;
		const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(el.style.transform || "");
		if (!m) continue;
		const x = cr.left + Number(m[1]), y = cr.top + Number(m[2]);
		if (x >= left + 24 && x <= right - 24 && y >= top + 24 && y <= bottom - 24 && isCanvas(x, y)) { candidates.push({ x, y, anchor: el.dataset.slug }); break; }
	}
	const c = clamp((left + right) / 2, top + Math.min(140, Math.max(40, (bottom - top) * 0.45)));
	const fallbacks = [];
	for (const [ox, oy] of [[0, 0], [24, 0], [-24, 0], [0, 24], [0, -24], [48, 0], [-48, 0], [0, 48], [0, -48], [72, 40], [-72, 40], [72, -40], [-72, -40]]) {
		const x = Math.max(left + 16, Math.min(right - 16, c.x + ox));
		const y = Math.max(top + 16, Math.min(bottom - 16, c.y + oy));
		if (isCanvas(x, y)) fallbacks.push({ x, y, anchor: null });
	}
	let pool = candidates.length ? candidates : fallbacks;
	if (!pool.length && requireCanvas) {
		// Dense pin clusters can cover the centre and every small offset with 44 px hit targets;
		// scan the visible canvas band for a clear point rather than sending gestures to a pin.
		const scanned = [];
		for (let j = 1; j <= 7; j += 1) {
			for (let i = 1; i <= 11; i += 1) {
				const x = left + ((right - left) * i) / 12;
				const y = top + ((bottom - top) * j) / 8;
				if (isCanvas(x, y)) scanned.push({ x, y, anchor: null });
			}
		}
		pool = scanned;
	}
	const pick = pool.length ? pool[slot % pool.length] : { ...c, anchor: null };
	return { ...pick, box: { left, right, top, bottom } };
}, { preferSlug, requireCanvas, slot });
const runWheelSweep = async (page, bucket, prefix, preferSlug) => {
	const pt = await sweepPoint(page, preferSlug, true);
	const before = await worldPose(page);
	await page.mouse.move(pt.x, pt.y);
	let y = before.y, stepsIn = 0, stepsOut = 0;
	const wheelAtCanvas = async (deltaY) => {
		let last = null;
		const baselineY = (await worldPose(page)).y;
		for (let attempt = 0; attempt < 5; attempt += 1) {
			const p = await sweepPoint(page, null, true, attempt);
			await page.mouse.move(p.x, p.y);
			await page.mouse.wheel(0, deltaY);
			await frameTick(page);
			const d = await pinProbe(page);
			last = d;
			if (Number.isFinite(d.pose?.y) && d.pose.y !== baselineY) return d;
		}
		return last;
	};
	while (y > 34 && stepsIn < 22) {
		const d = await wheelAtCanvas(-260);
		addSweepProbe(bucket, `${prefix}:in${stepsIn + 1}`, d);
		y = d.pose?.y ?? y;
		stepsIn += 1;
	}
	while (y < 3500 && stepsOut < 24) {
		const d = await wheelAtCanvas(260);
		addSweepProbe(bucket, `${prefix}:out${stepsOut + 1}`, d);
		y = d.pose?.y ?? y;
		stepsOut += 1;
	}
	const after = await worldPose(page);
	return { before, after, point: pt, stepsIn, stepsOut };
};
const runOrbitDrag = async (page, bucket, prefix, preferSlug) => {
	const pt = await sweepPoint(page, preferSlug, true);
	const before = await worldPose(page);
	await page.mouse.move(pt.x, pt.y);
	await page.mouse.down({ button: "right" });
	for (let i = 1; i <= 5; i += 1) {
		await page.mouse.move(pt.x + i * 18, pt.y + (i % 2 ? -5 : 5));
		await frameTick(page);
		addSweepProbe(bucket, `${prefix}:orbit${i}`, await pinProbe(page));
	}
	await page.mouse.up({ button: "right" });
	const after = await worldPose(page);
	const dh = Math.abs(((after.headingDeg - before.headingDeg + 540) % 360) - 180);
	return { before, after, headingDelta: Math.round(dh * 10) / 10 };
};
const touchFire = (page, events) => page.evaluate((events) => {
	const canvas = document.querySelector("canvas#c") ?? document.querySelector("canvas");
	for (const [type, id, x, y] of events) {
		canvas.dispatchEvent(new PointerEvent(type, {
			pointerType: "touch", pointerId: id, isPrimary: id === 101,
			clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1,
			bubbles: true, cancelable: true,
		}));
	}
}, events);
const runPinchSweep = async (page, bucket, prefix, preferSlug) => {
	const pt = await sweepPoint(page, preferSlug);
	const before = await worldPose(page);
	const gesture = async (startR, endR, twistDeg, steps, label) => {
		await touchFire(page, [["pointerdown", 101, pt.x - startR, pt.y], ["pointerdown", 102, pt.x + startR, pt.y]]);
		await frameTick(page);
		addSweepProbe(bucket, `${label}:down`, await pinProbe(page));
		let lx1 = pt.x - startR, ly1 = pt.y, lx2 = pt.x + startR, ly2 = pt.y;
		for (let i = 1; i <= steps; i += 1) {
			const t = i / steps;
			const r = startR + (endR - startR) * t;
			const a = (twistDeg * t * Math.PI) / 180;
			const dx = Math.cos(a) * r, dy = Math.sin(a) * r;
			lx1 = pt.x - dx; ly1 = pt.y - dy; lx2 = pt.x + dx; ly2 = pt.y + dy;
			await touchFire(page, [["pointermove", 101, lx1, ly1], ["pointermove", 102, lx2, ly2]]);
			await frameTick(page);
			addSweepProbe(bucket, `${label}:move${i}`, await pinProbe(page));
		}
		await touchFire(page, [["pointerup", 101, lx1, ly1], ["pointerup", 102, lx2, ly2]]);
		await frameTick(page);
	};
	let gIn = 0;
	while ((await worldPose(page)).y > 34 && gIn < 8) { await gesture(50, 165, 0, 4, `${prefix}:in${gIn + 1}`); gIn += 1; }
	let gOut = 0;
	while ((await worldPose(page)).y < 3500 && gOut < 8) { await gesture(165, 50, 0, 4, `${prefix}:out${gOut + 1}`); gOut += 1; }
	const headingBefore = (await worldPose(page)).headingDeg;
	await gesture(80, 80, 55, 5, `${prefix}:twist`);
	const after = await worldPose(page);
	const dh = Math.abs(((after.headingDeg - headingBefore + 540) % 360) - 180);
	return { before, after, headingBefore, headingAfter: after.headingDeg, headingDelta: Math.round(dh * 10) / 10 };
};
// Opaque-surface probe: the topmost element at the point must belong to the scope and the
// nearest painted background behind it must be fully opaque (alpha 1, no see-through).
const surfaceProbe = (page, selector, fx = 0.5, fy = 0.5) => page.evaluate(({ selector, fx, fy }) => {
	const scope = document.querySelector(selector);
	if (!scope) return { found: false };
	const rect = scope.getBoundingClientRect();
	const x = rect.left + rect.width * fx;
	const y = rect.top + rect.height * fy;
	const top = document.elementFromPoint(x, y);
	const belongs = Boolean(top && (top === scope || scope.contains(top)));
	const alphaOfColor = (value) => {
		if (!value || value === "transparent") return 0;
		const m = value.match(/rgba?\(([^)]+)\)/);
		if (!m) return 0;
		const parts = m[1].split(/[,\/\s]+/).filter(Boolean).map(Number);
		return parts.length > 3 ? parts[3] : 1;
	};
	const alphaOfImage = (value) => {
		if (!value || value === "none") return null;
		const matches = [...value.matchAll(/rgba?\(([^)]+)\)/g)];
		if (!matches.length) return 0;
		return Math.min(...matches.map((m) => {
			const parts = m[1].split(/[,\/\s]+/).filter(Boolean).map(Number);
			return parts.length > 3 ? parts[3] : 1;
		}));
	};
	let node = top;
	let opaque = null;
	let combined = 0;
	let layers = [];
	while (node && node !== document.documentElement) {
		const cs = getComputedStyle(node);
		const colorA = alphaOfColor(cs.backgroundColor);
		const imageA = alphaOfImage(cs.backgroundImage);
		const alpha = colorA > 0 && imageA !== null ? Math.min(colorA, imageA) : colorA > 0 ? colorA : imageA !== null ? imageA : 0;
		if (alpha > 0) {
			combined = combined + alpha * (1 - combined);
			layers.push({ node: `${node.tagName}.${String(node.className).slice(0, 60)}`, alpha });
			if (alpha >= 0.999 || combined >= 0.999) {
				opaque = { node: `${node.tagName}.${String(node.className).slice(0, 60)}`, alpha: combined, layerAlpha: alpha, color: cs.backgroundColor, image: cs.backgroundImage, layers };
				break;
			}
		}
		node = node.parentElement;
	}
	return { found: true, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, belongs, opaque, top: top ? `${top.tagName}.${String(top.className).slice(0, 60)}` : null };
}, { selector, fx, fy });

// ======================================================================= DESKTOP 1440×900
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
	const page = await context.newPage();
	page.setDefaultTimeout(120000);
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	const requests = [];
	page.on("request", (req) => { if (/\/api\/forms/i.test(req.url())) requests.push(req.url()); });
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await settleCamera(page);

	const baseState = await page.evaluate(() => {
		const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
		const rows = [...document.querySelectorAll("[data-rail-row]")];
		return {
			rail: r(".rail"), subject: r(".ce__subject"), side: r(".ce__side"),
			summary: [...document.querySelectorAll(".rail .sum__s")].map((e) => e.textContent.replace(/\s+/g, " ").trim()),
			rows: rows.length,
			ranked: rows.filter((el) => el.dataset.rank).length,
			unranked: rows.filter((el) => !el.dataset.rank).length,
			rankedLabel: document.querySelector("[data-rail-ranked-label]")?.textContent,
			unrankedLabel: document.querySelector("[data-rail-unranked]")?.textContent,
			rowHeights: [...new Set(rows.slice(0, 8).map((el) => Math.round(el.getBoundingClientRect().height)))],
			clipped: rows.flatMap((el) => [...el.querySelectorAll(".tx__n, .tx__2, .tx__3")]).filter((n) => n.scrollWidth > n.clientWidth + 1).length,
			overflow: document.documentElement.scrollWidth - innerWidth,
			trayHidden: document.querySelector("[data-compare-tray]")?.hidden,
			openDisabled: document.querySelector("[data-compare-open]")?.disabled,
			townOptions: [...document.querySelectorAll("[data-rail-town] option")].length,
			sortOptions: [...document.querySelectorAll("[data-rail-sort] option")].map((o) => o.textContent.trim()),
			inView: document.querySelector("[data-rail-inview]")?.getAttribute("aria-pressed"),
			robots: document.querySelector('meta[name="robots"]')?.getAttribute("content") ?? null,
		};
	});
	evidence.desktopBase = baseState;
	check(Math.round(baseState.subject.w) === 320, "desktop 1440: left rail is the designed 320px", JSON.stringify(baseState.subject));
	check(baseState.rows === 150 && baseState.ranked === 15 && baseState.unranked === 135, "desktop rail carries all 150 listings (15 ranked, 135 not ranked)", JSON.stringify({ rows: baseState.rows, ranked: baseState.ranked, unranked: baseState.unranked }));
	check(baseState.rankedLabel === "Ranked · 15" && baseState.unrankedLabel === "Not ranked · 135", "desktop rail separates ranked and not-ranked groups honestly", `${baseState.rankedLabel} / ${baseState.unrankedLabel}`);
	check(baseState.summary.some((s) => s.includes("Median from") && s.includes("USD 335,247")) && baseState.summary.some((s) => s.includes("Developments") && s.includes("150") && s.includes("15 priced")) && baseState.summary.some((s) => s.includes("Checked") && s.includes("31 Dec 2026")), "desktop summary strip shows median from, developments and checked date", JSON.stringify(baseState.summary));
	check(baseState.rowHeights.length === 1 && baseState.rowHeights[0] === 64, "desktop rail rows are 64px tall", JSON.stringify(baseState.rowHeights));
	check(baseState.clipped === 0, "desktop rail: no drawn row line is clipped", `clipped=${baseState.clipped}`);
	check(baseState.townOptions >= 14 && baseState.sortOptions.join("|") === "Price|Price / m²|Delivery|Bedrooms", "desktop controls expose town, In view and the four sort options", JSON.stringify(baseState.sortOptions));
	check(baseState.inView === "true", "desktop In view starts on at city view", String(baseState.inView));
	check(baseState.trayHidden === true && baseState.openDisabled === true, "desktop compare tray is hidden and disabled below two picks", JSON.stringify({ hidden: baseState.trayHidden, disabled: baseState.openDisabled }));
	check(baseState.overflow <= 0, "desktop 1440: no horizontal overflow", `overflow=${baseState.overflow}`);
	check((await belowFloor(page)).length === 0, "desktop browse: no visible text below the 10px floor", JSON.stringify(await belowFloor(page)));
	check(Boolean(baseState.robots), "/explore selection/compare URL exposes a noindex robots directive", String(baseState.robots));
	const railSurface = await surfaceProbe(page, ".rail", 0.45, 0.45);
	const sideSurface = await surfaceProbe(page, ".ce__side", 0.5, 0.5);
	evidence.desktopSurfaces = { railSurface, sideSurface };
	check(railSurface.found && railSurface.belongs && railSurface.opaque && railSurface.opaque.alpha >= 0.999, "desktop rail surface is fully opaque (alpha 1) with no world UI visible through it", JSON.stringify(railSurface));
	check(sideSurface.found && sideSurface.belongs && sideSurface.opaque && sideSurface.opaque.alpha >= 0.999, "desktop right panel surface is fully opaque (alpha 1) with no world UI visible through it", JSON.stringify(sideSurface));

	// Row hover <-> pin highlight: wait for the opening to finish so the rest pins are on screen,
	// then use a pin that is visible and unobscured in the open world band.
	await waitOpeningDone(page);
	await settleCamera(page);
	await page.waitForTimeout(200);
	const hoverPin = await page.evaluate(() => {
		const ce = document.querySelector("[data-explore]");
		const rail = ce.querySelector(".ce__subject").getBoundingClientRect();
		const side = ce.querySelector("[data-explore-side]").getBoundingClientRect();
		for (const p of ce.querySelectorAll("#openingPins .aw4-pin[data-slug]")) {
			if (p.style.visibility !== "visible" || Number(p.style.opacity || "1") <= 0.5) continue;
			const hit = p.querySelector(".aw4-pin-hit")?.getBoundingClientRect();
			if (!hit) continue;
			const cx = hit.left + hit.width / 2, cy = hit.top + hit.height / 2;
			if (cx < rail.right + 20 || cx > side.left - 20 || cy < 80 || cy > 880) continue;
			if (!p.contains(document.elementFromPoint(cx, cy))) continue;
			const row = ce.querySelector(`[data-rail-row][data-slug="${CSS.escape(p.dataset.slug)}"]`);
			if (row) return { row: p.dataset.slug, pin: p.dataset.slug, x: cx, y: cy };
		}
		return { row: null, pin: null, x: null, y: null };
	});
	evidence.hover = hoverPin;
	if (hoverPin.row) {
		const row = page.locator(`[data-rail-row][data-slug="${hoverPin.row}"] [data-rail-select]`).first();
		await row.scrollIntoViewIfNeeded();
		const rb = await row.boundingBox();
		await page.mouse.move(rb.x + Math.min(150, rb.width / 2), rb.y + rb.height / 2);
		await page.waitForTimeout(160);
		const hot = await page.evaluate((slug) => document.querySelector(`#openingPins .aw4-pin[data-slug="${CSS.escape(slug)}"]`)?.classList.contains("is-hot") ?? false, hoverPin.row);
		check(hot, "desktop row hover highlights that listing's world pin", `slug=${hoverPin.row} hot=${hot}`);
		await page.mouse.move(700, 400);
		await page.waitForTimeout(120);
	} else check(false, "desktop row hover highlights that listing's world pin", "no visible unobscured pin in the open band");
	if (hoverPin.pin) {
		await page.mouse.move(hoverPin.x, hoverPin.y);
		await page.waitForTimeout(160);
		const rowHot = await page.evaluate((slug) => document.querySelector(`[data-rail-row][data-slug="${CSS.escape(slug)}"]`)?.classList.contains("is-hover-pin") ?? false, hoverPin.pin);
		check(rowHot, "desktop pin hover highlights the matching rail row", `slug=${hoverPin.pin} rowHot=${rowHot}`);
		await page.mouse.move(700, 400);
	} else check(false, "desktop pin hover highlights the matching rail row", "no visible unobscured pin in the open band");

	// Select Hygge from the rail.
	await page.locator('[data-rail-row][data-slug="hygge"] [data-rail-select]').first().click();
	await page.waitForTimeout(700);
	const selected = await page.evaluate(() => ({
		url: location.search, selected: document.querySelector("[data-explore]").dataset.selected,
		rowSel: document.querySelector('[data-rail-row][data-slug="hygge"]').classList.contains("is-sel"),
		title: document.querySelector("[data-listing-detail] .ld__title")?.textContent.trim(),
		leader: document.querySelector(".ce__leader")?.getAttribute("data-leader"),
		addLabel: document.querySelector("[data-compare-add] [data-compare-add-label]")?.textContent.trim(),
	}));
	evidence.desktopSelected = selected;
	check(selected.url.includes("dev=hygge") && selected.selected === "hygge" && selected.rowSel, "desktop: clicking a rail row selects it and puts dev=hygge in the URL", JSON.stringify(selected));
	check(selected.title === "Hygge" && selected.leader === "on", "desktop selection opens the right panel and feeds the existing leader line", JSON.stringify({ title: selected.title, leader: selected.leader }));
	check(selected.addLabel === "Add to compare", "desktop right panel starts with Add to compare", String(selected.addLabel));
	await settleCamera(page);
	await shot(page, "desktop-s1-browse-selected");

	// Right panel Add / In compare toggle syncs with checkbox, tray and URL.
	await page.click("[data-compare-add]");
	await page.waitForTimeout(250);
	const onePick = await page.evaluate(() => ({
		url: location.search,
		trayHidden: document.querySelector("[data-compare-tray]").hidden,
		openDisabled: document.querySelector("[data-compare-open]").disabled,
		hint: document.querySelector("[data-compare-hint]").textContent.trim(),
		pressed: document.querySelector('[data-compare-toggle="hygge"]').getAttribute("aria-pressed"),
		chips: [...document.querySelectorAll("[data-chip]")].map((e) => e.querySelector("b")?.textContent),
		addLabel: document.querySelector("[data-compare-add] [data-compare-add-label]")?.textContent.trim(),
	}));
	check(onePick.url.includes("compare=hygge") && onePick.trayHidden === false && onePick.openDisabled === true && onePick.hint === "Pick 2–4", "desktop one pick: URL/tray appear, Compare stays disabled below two", JSON.stringify(onePick));
	check(onePick.pressed === "true" && onePick.addLabel === "In compare ✓ 1" && onePick.chips.join(",") === "1", "desktop right panel toggle syncs with row checkbox and tray chip (1 = pick order)", JSON.stringify({ pressed: onePick.pressed, addLabel: onePick.addLabel, chips: onePick.chips }));
	await page.click("[data-compare-add]");
	await page.waitForTimeout(250);
	const zeroPick = await page.evaluate(() => ({ url: location.search, trayHidden: document.querySelector("[data-compare-tray]").hidden, pressed: document.querySelector('[data-compare-toggle="hygge"]').getAttribute("aria-pressed"), addLabel: document.querySelector("[data-compare-add] [data-compare-add-label]")?.textContent.trim() }));
	check(!zeroPick.url.includes("compare=") && zeroPick.trayHidden === true && zeroPick.pressed === "false" && zeroPick.addLabel === "Add to compare", "desktop toggling In compare off clears URL, tray, checkbox and label", JSON.stringify(zeroPick));

	// Add all four picks in order through the rail checkboxes.
	for (const slug of PICK_SLUGS) {
		const toggle = page.locator(`[data-compare-toggle="${slug}"]`);
		await toggle.scrollIntoViewIfNeeded();
		await toggle.click();
		await page.waitForTimeout(160);
	}
	await settleCamera(page);
	await page.waitForTimeout(350);
	const four = await page.evaluate(() => {
		const pins = [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((e) => {
			const b = e.querySelector(".aw4-pin-num").getBoundingClientRect();
			return { slug: e.dataset.slug, pick: Number(e.dataset.pick), cx: b.left + b.width / 2, cy: b.top + b.height / 2 };
		});
		const rail = document.querySelector(".ce__subject").getBoundingClientRect();
		const side = document.querySelector("[data-explore-side]").getBoundingClientRect();
		return {
			url: location.search,
			chips: [...document.querySelectorAll("[data-chip]")].map((e) => e.querySelector("b")?.textContent),
			checked: [...document.querySelectorAll("[data-rail-row] [aria-pressed=\"true\"]")].map((e) => e.closest("[data-rail-row]").dataset.slug),
			openDisabled: document.querySelector("[data-compare-open]").disabled,
			pins, band: { left: rail.right, right: side.left },
			nativeOpacity: getComputedStyle(document.querySelector("#areaPin")).opacity,
			addLabel: document.querySelector("[data-compare-add] [data-compare-add-label]")?.textContent.trim(),
			overflow: document.documentElement.scrollWidth - innerWidth,
		};
	});
	const expectedFour = await worldProjection(page, PICK_SLUGS);
	const pinErrors = four.pins.map((pin) => {
		const expect = expectedFour.points[pin.slug];
		return { slug: pin.slug, dx: expect ? Math.abs(pin.cx - expect.x) : 999, dy: expect ? Math.abs(pin.cy - expect.y) : 999, inBand: pin.cx >= four.band.left + 6 && pin.cx <= four.band.right - 6 };
	});
	evidence.desktopFourPicks = { four, expectedFour, pinErrors };
	check(four.url.includes("compare=hygge,mayan-view,404-tulum,sands-tulum") && four.chips.join(",") === "1,2,3,4" && four.checked.join(",") === PICK_SLUGS.join(","), "desktop four picks: URL, chips, checkboxes keep pick order 1-4", JSON.stringify({ url: four.url, chips: four.chips, checked: four.checked }));
	four.pins.sort((a, b) => a.pick - b.pick);
	check(four.pins.length === 4 && four.pins.map((p) => `${p.pick}:${p.slug}`).join(",") === "1:hygge,2:mayan-view,3:404-tulum,4:sands-tulum", "desktop four numbered pins 1-4 label the picks", JSON.stringify(four.pins.map((p) => `${p.pick}:${p.slug}`)));
	check(pinErrors.every((p) => p.dx <= 2 && p.dy <= 2), "desktop picked pins sit at their real projected GPS (<=2px)", JSON.stringify(pinErrors));
	check(pinErrors.every((p) => p.inBand), "desktop picked pins are eased into the open world band between rail and panel (not clamped)", JSON.stringify(pinErrors.map((p) => ({ s: p.slug, inBand: p.inBand }))));
	check(four.nativeOpacity === "0" || Number(four.nativeOpacity) < 0.05, "desktop picked selection does not duplicate its numbered pin with a native popup pin", `nativeOpacity=${four.nativeOpacity}`);
	check(four.addLabel === "In compare ✓ 1" && !four.openDisabled, "desktop selected Hygge stays pick 1 while tray is enabled", JSON.stringify({ addLabel: four.addLabel, openDisabled: four.openDisabled }));
	check(four.overflow <= 0, "desktop S2: no horizontal overflow", String(four.overflow));
	check((await belowFloor(page)).length === 0, "desktop S2: no visible text below the 10px floor", JSON.stringify(await belowFloor(page)));
	await shot(page, "desktop-s2-four-picks");

	// Open the compare sheet; record pre-open camera and rail scroll.
	await page.evaluate(() => { document.querySelector("[data-rail-rows]").scrollTop = 240; });
	await page.waitForTimeout(120);
	const preOpen = await page.evaluate(() => ({
		cam: document.querySelector("[data-explore]").__atlasWorld.getCamera(),
		scroll: document.querySelector("[data-rail-rows]").scrollTop,
		url: location.search,
		path: location.pathname,
		selected: document.querySelector("[data-explore]").dataset.selected,
	}));
	await page.click("[data-compare-open]");
	await page.waitForTimeout(900);
	await settleCamera(page);
	const sheetInfo = await page.evaluate(() => {
		const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
		const sheet = document.querySelector("[data-compare-sheet]");
		const cs = getComputedStyle(sheet);
		const cols = [...document.querySelectorAll(".cmp-head[data-compare-col]")];
		const pins = [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((e) => { const b = e.querySelector(".aw4-pin-num").getBoundingClientRect(); return { slug: e.dataset.slug, pick: Number(e.dataset.pick), cx: b.left + b.width / 2, cy: b.top + b.height / 2 }; });
		const bus = [...document.querySelectorAll("[data-compare-bus] polyline")].map((e) => ({ slug: e.dataset.compareBusLine, pts: e.getAttribute("points").trim().split(/\s+/).map((pair) => pair.split(",").map(Number)) }));
		const lights = [...document.querySelectorAll("[data-compare-lit]")].map((e) => { const b = e.getBoundingClientRect(); return { x: b.x, w: b.width, display: getComputedStyle(e).display }; });
		return {
			url: location.search,
			open: document.querySelector("[data-explore]").dataset.compare,
			sheet: r("[data-compare-sheet]"), bar: r(".sheet__bar"), head: r(".cmp-head"), lgrid: r(".cmp-lhead"),
			scroll: r("[data-compare-scroll]"), foot: r(".cmp-foot"),
			scrollH: document.querySelector("[data-compare-scroll]").scrollHeight,
			scrollC: document.querySelector("[data-compare-scroll]").clientHeight,
			cols: cols.map((e) => ({ slug: e.dataset.compareCol, pick: e.dataset.pick, rect: e.getBoundingClientRect().toJSON(), photo: e.querySelector(".cmp-head__pic img")?.getBoundingClientRect().toJSON() ?? null })),
			backdrop: cs.backdropFilter || cs.webkitBackdropFilter,
			bg: cs.backgroundImage,
			pins, bus, lights,
			marks: [...document.querySelectorAll(".cmp-cell .mark")].map((e) => e.textContent.trim()),
			labels: [...document.querySelectorAll(".cmp-label")].map((e) => e.dataset.compareLabel),
			missing: [...document.querySelectorAll(".cmp-cell .cmp-miss")].map((e) => e.textContent.trim()),
			subtitle: document.querySelector("[data-compare-subtitle]")?.textContent,
			barText: document.querySelector(".sheet__bar")?.textContent.replace(/\s+/g, " ").trim(),
			deliveryNote: document.querySelector('[data-compare-sheet] [data-compare-group="delivery"]')?.textContent.replace(/\s+/g, " ").trim() ?? "",
			priceNote: document.querySelector('[data-compare-sheet] [data-compare-group="price"]')?.textContent.replace(/\s+/g, " ").trim() ?? "",
			hoodCell: (() => { const l = document.querySelector('.cmp-label[data-compare-label="hood"]'); if (!l) return null; const cells = []; let n = l.nextElementSibling; while (n && n.classList.contains("cmp-cell")) { cells.push(n.textContent.replace(/\s+/g, " ").trim()); n = n.nextElementSibling; } return cells; })(),
			overflow: document.documentElement.scrollWidth - innerWidth,
			railHidden: getComputedStyle(document.querySelector(".ce__subject")).visibility,
			sideHidden: getComputedStyle(document.querySelector(".ce__side")).visibility,
		};
	});
	const stageInfo = await page.evaluate(() => { const b = document.querySelector(".ce__stage").getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; });
	evidence.sheet = sheetInfo;
	check(sheetInfo.url === preOpen.url && sheetInfo.open === "open", "desktop Compare opens the sheet without rewriting the URL", JSON.stringify({ before: preOpen.url, after: sheetInfo.url, open: sheetInfo.open }));
	check(Math.round(sheetInfo.sheet.y) === 287 && Math.round(sheetInfo.sheet.h) === 613 && Math.round(sheetInfo.bar.h) === 40 && Math.round(sheetInfo.head.h) === 100 && Math.round(sheetInfo.foot.h) === 56, "desktop sheet geometry: 220px strip, 613px sheet, 40px bar, 100px header, 56px footer", JSON.stringify({ sheet: sheetInfo.sheet, bar: sheetInfo.bar, head: sheetInfo.head, foot: sheetInfo.foot }));
	check(Math.round(sheetInfo.lgrid.w) === 168 && sheetInfo.cols.length === 4 && sheetInfo.cols.every((c) => Math.round(c.rect.width) === 318), "desktop compare grid: 168px label column + four 318px pick columns", JSON.stringify({ label: sheetInfo.lgrid.w, cols: sheetInfo.cols.map((c) => c.rect.width) }));
	check(sheetInfo.cols[0].photo && Math.round(sheetInfo.cols[0].photo.width) === 128 && Math.round(sheetInfo.cols[0].photo.height) === 80, "desktop compare header photo is 128×80 (16:10)", JSON.stringify(sheetInfo.cols[0].photo));
	check(sheetInfo.backdrop === "none" && /rgb\(/.test(sheetInfo.bg) && !/rgba\(/.test(sheetInfo.bg), "desktop compare sheet is flat opaque material with no backdrop blur or alpha background", JSON.stringify({ backdrop: sheetInfo.backdrop, bg: sheetInfo.bg }));
	check(sheetInfo.railHidden === "hidden" && sheetInfo.sideHidden === "hidden", "desktop compare hides rail and right panel while the world stays mounted", JSON.stringify({ rail: sheetInfo.railHidden, side: sheetInfo.sideHidden }));
	const sheetSurfaceA = await surfaceProbe(page, "[data-compare-sheet]", 0.5, 0.55);
	const sheetSurfaceB = await surfaceProbe(page, "[data-compare-sheet]", 0.2, 0.65);
	evidence.desktopSheetSurfaces = { sheetSurfaceA, sheetSurfaceB };
	check(sheetSurfaceA.found && sheetSurfaceA.belongs && sheetSurfaceA.opaque?.alpha >= 0.999 && sheetSurfaceB.found && sheetSurfaceB.belongs && sheetSurfaceB.opaque?.alpha >= 0.999, "desktop compare sheet is fully opaque (alpha 1) at sampled Units/grid points with no world overlay visible through it", JSON.stringify({ a: sheetSurfaceA, b: sheetSurfaceB }));

	const stripProjection = await worldProjection(page, PICK_SLUGS);
	const stripTop = stageInfo.top;
	const stripBottom = stageInfo.top + 220;
	const pinFill = sheetInfo.pins.map((pin) => {
		const p = stripProjection.points[pin.slug];
		return { slug: pin.slug, dx: p ? Math.abs(pin.cx - p.x) : 999, dy: p ? Math.abs(pin.cy - p.y) : 999, inside: pin.cy > stripTop && pin.cy < stripBottom && pin.cx > 0 && pin.cx < stageInfo.width };
	});
	check(sheetInfo.pins.length === 4 && pinFill.every((p) => p.dx <= 2 && p.dy <= 2), "compare strip numbered pins sit at real projected GPS (<=2px)", JSON.stringify(pinFill));
	check(pinFill.every((p) => p.inside), "compare strip all four picked pins are in view inside the 220px world strip", JSON.stringify(pinFill));
	const colCenters = sheetInfo.cols.map((c) => ({ slug: c.slug, x: c.rect.left + c.rect.width / 2 - stageInfo.left }));
	const busChecks = sheetInfo.bus.map((line) => {
		const first = line.pts[0], last = line.pts[line.pts.length - 1];
		const pin = sheetInfo.pins.find((p) => p.slug === line.slug);
		const col = colCenters.find((c) => c.slug === line.slug);
		const orth = line.pts.every((pt, i, all) => i === 0 || Math.abs(pt[0] - all[i - 1][0]) <= 0.5 || Math.abs(pt[1] - all[i - 1][1]) <= 0.5);
		return { slug: line.slug, n: line.pts.length, orth, lane: line.pts[1]?.[1], startNearPin: Boolean(pin) && Math.abs(first[0] - (pin.cx - stageInfo.left)) <= 2 && Math.abs(first[1] - (pin.cy - stripTop)) <= 2, endsAtCol: Boolean(col) && Math.abs(last[0] - col.x) <= 1 && Math.abs(last[1] - 220) <= 1 };
	});
	check(sheetInfo.bus.length === 4 && busChecks.every((b) => b.n === 4 && b.orth && b.startNearPin && b.endsAtCol), "compare strip draws four orthogonal H/V bus lines from pins into their column headers", JSON.stringify(busChecks));
	check(new Set(busChecks.map((b) => b.lane)).size === 4, "compare bus lines use separate lanes (no riser crosses another)", JSON.stringify(busChecks.map((b) => [b.slug, b.lane])));
	check(sheetInfo.lights.every((l, i) => l.display !== "none" && Math.abs((l.x + l.w / 2) - (sheetInfo.cols[i].rect.left + sheetInfo.cols[i].rect.width / 2 - stageInfo.left)) <= 1), "compares column lit edges align with the four headers", JSON.stringify(sheetInfo.lights));

	check(sheetInfo.marks.length === 2 && sheetInfo.marks.includes("Lowest · USD") && sheetInfo.marks.includes("Lowest / m² · USD") && !sheetInfo.marks.some((m) => /Earliest/i.test(m)), "desktop compare marks: Lowest · USD and Lowest / m² · USD only; no Earliest when all picks delivered", JSON.stringify(sheetInfo.marks));
	check(/All four have delivered/.test(sheetInfo.deliveryNote) && /no Earliest mark when every pick is ready/.test(sheetInfo.deliveryNote), "delivery group note states the delivered-first rule honestly", sheetInfo.deliveryNote.slice(0, 220));
	check(/USD marks cover picks 1, 2, 3/.test(sheetInfo.priceNote) && /4 publishes in MXN/.test(sheetInfo.priceNote), "price group scopes USD marks and names pick 4 in MXN", sheetInfo.priceNote.slice(0, 240));
	check(!/FX 2026-12-14/.test(sheetInfo.barText) && /no current exchange rate/.test(sheetInfo.subtitle ?? "") && /snapshot 14 Dec 2026/.test(sheetInfo.subtitle ?? "") && /2 currencies/.test(sheetInfo.subtitle ?? ""), "compare bar states 2 currencies, no current exchange rate and snapshot date (no fake FX date)", String(sheetInfo.subtitle));
	// Current staging publishes unit types on 2 picks, bathrooms on 1 and financing on 1, while lot is
	// null for all four: populated rows show, and the all-null row is hidden rather than faked.
	check(!sheetInfo.labels.includes("lot") && ["unit-types", "bathrooms", "financing"].every((k) => sheetInfo.labels.includes(k)), "rows with published values (unit types, bathrooms, financing) are shown and the all-null lot row is hidden, not faked", JSON.stringify(sheetInfo.labels));
	check(sheetInfo.missing.length >= 4 && sheetInfo.missing.every((m) => m === "Not published by the developer"), "blank cells say Not published by the developer honestly", `count=${sheetInfo.missing.length}`);
	check(Array.isArray(sheetInfo.hoodCell) && /Region 10/.test(sheetInfo.hoodCell[2] ?? "") && /Label in prose only/.test(sheetInfo.hoodCell[2] ?? ""), "404 Tulum neighbourhood is prose-derived Region 10 and qualified Label in prose only", JSON.stringify(sheetInfo.hoodCell));
	check(sheetInfo.overflow <= 0, "desktop S3: no horizontal overflow", String(sheetInfo.overflow));
	check((await belowFloor(page)).length === 0, "desktop S3: no visible text below the 10px floor", JSON.stringify(await belowFloor(page)));
	await shot(page, "desktop-s3-compare-open");

	// Scrolled state + sticky header/label.
	await page.evaluate(() => { const e = document.querySelector("[data-compare-scroll]"); e.scrollTop = e.scrollHeight; });
	await page.waitForTimeout(200);
	const sticky = await page.evaluate(() => {
		const sc = document.querySelector("[data-compare-scroll]").getBoundingClientRect();
		const head = document.querySelector(".cmp-head").getBoundingClientRect();
		const lh = document.querySelector(".cmp-lhead").getBoundingClientRect();
		const firstLabel = [...document.querySelectorAll(".cmp-label")].find((e) => !e.hidden)?.getBoundingClientRect();
		return { scrollTop: document.querySelector("[data-compare-scroll]").scrollTop, scTop: sc.top, headTop: head.top, lhLeft: lh.left, lhTop: lh.top, labelLeft: firstLabel?.left, max: document.querySelector("[data-compare-scroll]").scrollHeight - document.querySelector("[data-compare-scroll]").clientHeight };
	});
	evidence.sticky = sticky;
	check(sticky.scrollTop > 0 && sticky.scrollTop === sticky.max, "desktop S3b reaches the bottom of the compare grid", JSON.stringify(sticky));
	check(Math.abs(sticky.headTop - sticky.scTop) <= 1 && Math.abs(sticky.lhTop - sticky.scTop) <= 1 && Math.abs(sticky.lhLeft) <= 1 && Math.abs(sticky.labelLeft ?? 99) <= 1, "desktop S3b: header row and 168px label column stay sticky at top/left", JSON.stringify(sticky));
	await shot(page, "desktop-s3b-compare-scrolled");

	// Only differences toggle.
	await page.evaluate(() => { document.querySelector("[data-compare-scroll]").scrollTop = 0; });
	await page.click("[data-compare-diff]");
	await page.waitForTimeout(150);
	const diffOn = await page.evaluate(() => ({
		pressed: document.querySelector("[data-compare-diff]").getAttribute("aria-pressed"),
		isDiff: document.querySelector("[data-compare-sheet]").classList.contains("is-diff"),
		hiddenLabels: [...document.querySelectorAll(".cmp-label[hidden]")].map((e) => e.dataset.compareLabel),
		hiddenCells: document.querySelectorAll(".cmp-cell[hidden]").length,
		hint: document.querySelector("[data-compare-diff-hint]")?.textContent,
		hintVisible: getComputedStyle(document.querySelector("[data-compare-diff-hint]")).display !== "none",
	}));
	check(diffOn.pressed === "true" && diffOn.isDiff && diffOn.hiddenLabels.length > 0 && diffOn.hiddenCells === diffOn.hiddenLabels.length * 4 && diffOn.hintVisible && Boolean(diffOn.hint), "Only differences toggle hides identical rows across all picks and names the rule", JSON.stringify(diffOn));
	await page.click("[data-compare-diff]");
	await page.waitForTimeout(120);
	const diffOff = await page.evaluate(() => ({ pressed: document.querySelector("[data-compare-diff]").getAttribute("aria-pressed"), hidden: document.querySelectorAll(".cmp-label[hidden], .cmp-cell[hidden]").length }));
	check(diffOff.pressed === "false" && diffOff.hidden === 0, "Only differences toggle restores every row when switched off", JSON.stringify(diffOff));

	// Ask about these (n) -> prefilled EnquiryForm local test sink, no network.
	await page.click("[data-compare-ask]");
	await page.waitForTimeout(200);
	const askInfo = await page.evaluate(() => ({
		visible: !document.querySelector("[data-compare-enq]").hidden,
		title: document.querySelector("[data-compare-enq-title]")?.textContent.trim(),
		picks: [...document.querySelectorAll("[data-enq-pick]")].map((e) => e.textContent.trim()),
		input: document.querySelector('[data-compare-enq] input[name="picks"]')?.value ?? null,
		mode: document.querySelector("[data-compare-enq] [data-enquiry]")?.dataset.enquiryMode ?? document.querySelector("[data-compare-enq] [data-enquiry-form]")?.dataset.enquiryMode ?? null,
		compareStillOpen: document.querySelector("[data-explore]").dataset.compare,
	}));
	check(askInfo.visible && askInfo.title === "Ask about these (4)" && askInfo.picks.length === 4 && askInfo.input === PICK_SLUGS.join(","), "Ask about these (4) opens the composer with four picks prefilled", JSON.stringify(askInfo));
	check(askInfo.mode === "no-send" && askInfo.compareStillOpen === "open", "compare enquiry uses the existing EnquiryForm in no-send local mode", JSON.stringify({ mode: askInfo.mode, compare: askInfo.compareStillOpen }));
	await page.fill("[data-compare-enq] input[name=email]", "compare-proof@example.test");
	const reqBefore = requests.length;
	await page.click("[data-compare-enq] [data-enquiry-submit]");
	await page.waitForTimeout(350);
	const askSubmit = await page.evaluate(() => ({
		status: document.querySelector("[data-compare-enq] [data-enquiry-status]")?.textContent.trim() ?? "",
		stillOpen: !document.querySelector("[data-compare-enq]").hidden,
		url: location.pathname + location.search,
	}));
	check(/not connected|Nothing is sent/i.test(askSubmit.status) && requests.length === reqBefore, "compare enquiry submits to the local test sink only; nothing is sent over the network", JSON.stringify({ status: askSubmit.status, requests: requests.length - reqBefore }));
	check(askSubmit.stillOpen && askSubmit.url === preOpen.path + preOpen.url, "compare enquiry submit does not navigate or clear the compare sheet state", JSON.stringify({ ask: askSubmit.url, expected: preOpen.path + preOpen.url }));
	await page.keyboard.press("Escape");
	await page.waitForTimeout(200);
	const askClosed = await page.evaluate(() => ({ enqHidden: document.querySelector("[data-compare-enq]").hidden, compare: document.querySelector("[data-explore]").dataset.compare }));
	check(askClosed.enqHidden === true && askClosed.compare === "open", "Escape closes the enquiry composer first and keeps compare open", JSON.stringify(askClosed));

	// Close compare with Escape; camera, rail and selection restore exactly.
	await page.keyboard.press("Escape");
	await page.waitForTimeout(350);
	await settleCamera(page);
	const postClose = await page.evaluate(() => ({
		cam: document.querySelector("[data-explore]").__atlasWorld.getCamera(),
		scroll: document.querySelector("[data-rail-rows]").scrollTop,
		url: location.search,
		selected: document.querySelector("[data-explore]").dataset.selected,
		open: document.querySelector("[data-explore]").dataset.compare,
		focus: document.activeElement?.hasAttribute?.("data-compare-open") ?? false,
		tray: !document.querySelector("[data-compare-tray]").hidden,
		worldSelection: document.querySelector("[data-explore]").__atlasWorld.getState().selection?.slug ?? null,
	}));
	const sameCam = JSON.stringify(postClose.cam.pose) === JSON.stringify(preOpen.cam.pose);
	evidence.closeRestore = { preOpen, postClose, sameCam };
	check(postClose.open === "closed" && postClose.url === preOpen.url && postClose.selected === preOpen.selected && postClose.tray, "Escape closes compare and restores the browse URL, selection and tray", JSON.stringify(postClose));
	check(sameCam, "Escape restores the pre-compare camera pose exactly", `pre=${JSON.stringify(preOpen.cam.pose)} post=${JSON.stringify(postClose.cam.pose)}`);
	check(postClose.scroll === preOpen.scroll && postClose.focus, "Escape restores the rail scroll position and returns focus to the compare opener", JSON.stringify({ scrollBefore: preOpen.scroll, scrollAfter: postClose.scroll, focus: postClose.focus }));
	check(postClose.worldSelection === "hygge", "Escape puts the selected listing's world selection back without re-framing", String(postClose.worldSelection));

	// Reopen: remove pick 2; order renumbers 3->2, 4->3, URL/columns/pins/chips stay stable.
	await page.click("[data-compare-open]");
	await page.waitForTimeout(500);
	await page.evaluate(() => document.querySelector('[data-compare-remove="mayan-view"]').click());
	await page.waitForTimeout(350);
	await settleCamera(page);
	const renumbered = await page.evaluate(() => ({
		url: location.search,
		open: document.querySelector("[data-explore]").dataset.compare,
		cols: [...document.querySelectorAll(".cmp-head[data-compare-col]")].map((h) => ({ slug: h.dataset.compareCol, pick: h.dataset.pick, title: h.querySelector("b")?.textContent })),
		pins: [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((e) => ({ slug: e.dataset.slug, pick: e.dataset.pick, text: e.querySelector(".aw4-pin-num")?.textContent.trim() ?? "" })),
		chips: [...document.querySelectorAll("[data-chip]")].map((e) => e.textContent.trim()),
		marks: [...document.querySelectorAll(".cmp-cell .mark")].map((e) => e.textContent.trim()),
		subtitle: document.querySelector("[data-compare-subtitle]")?.textContent,
		colsCount: document.querySelector(".cmp-grid")?.style.getPropertyValue("--cmp-count"),
	}));
	evidence.renumber = renumbered;
	check(renumbered.url.includes("compare=hygge,404-tulum,sands-tulum") && renumbered.open === "open" && renumbered.cols.map((c) => `${c.pick}:${c.slug}`).join(",") === "1:hygge,2:404-tulum,3:sands-tulum", "removing pick 2 renumbers remaining columns/pins in stable order while compare stays open", JSON.stringify(renumbered.cols));
	renumbered.pins.sort((a, b) => Number(a.pick) - Number(b.pick));
	check(renumbered.pins.map((p) => `${p.pick}:${p.text}`).join(",") === "1:1,2:2,3:3" && renumbered.chips.join(",") === "1×,2×,3×" && renumbered.colsCount === "3", "after removal pins, chips and grid count renumber 1-3", JSON.stringify({ pins: renumbered.pins, chips: renumbered.chips, cols: renumbered.colsCount }));
	check(/^3 picks/.test(renumbered.subtitle ?? "") && renumbered.marks.includes("Lowest / m² · USD"), "after removal subtitle and marks recount honestly (3 picks)", String(renumbered.subtitle));
	await page.keyboard.press("Escape");
	await page.waitForTimeout(300);

	// Outside-world listing: no pin, no camera move, honest row/detail/header labels, no bus.
	const outsidePage = await context.newPage();
	outsidePage.setDefaultTimeout(120000);
	const outsideErrors = [];
	outsidePage.on("pageerror", (error) => outsideErrors.push(String(error)));
	await outsidePage.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(outsidePage);
	await waitOpeningDone(outsidePage);
	await settleCamera(outsidePage);
	const outsideRow = await outsidePage.evaluate(() => {
		const rows = [...document.querySelectorAll("[data-rail-row].is-outside")].map((r) => ({ slug: r.dataset.slug, text: r.querySelector(".tx__3")?.textContent.trim() }));
		return { rows, count: document.querySelectorAll("[data-rail-row]").length };
	});
	check(outsideRow.rows.length === 3 && outsideRow.rows.every((r) => r.text === "Outside the 3D area") && outsideRow.rows.map((r) => r.slug).sort().join(",") === "kachava-jungla,kinkax,neea", "outside-world rail rows are exactly kachava-jungla, kinkax and neea and say Outside the 3D area (extent-derived, not slug list)", JSON.stringify(outsideRow.rows));
	const camBeforeOutside = await outsidePage.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.getCamera());
	await outsidePage.locator('[data-rail-row][data-slug="kinkax"] [data-rail-select]').first().click();
	await outsidePage.waitForTimeout(600);
	const outsideSelect = await outsidePage.evaluate(() => ({
		url: location.search,
		selected: document.querySelector("[data-explore]").dataset.selected,
		cam: document.querySelector("[data-explore]").__atlasWorld.getCamera(),
		worldSelection: document.querySelector("[data-explore]").__atlasWorld.getState().selection,
		detailOutside: document.querySelector("[data-detail-outside]")?.textContent.trim() ?? null,
		navPinOpacity: getComputedStyle(document.querySelector("#areaPin")).opacity,
		nativePins: [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].length,
	}));
	check(outsideSelect.url.includes("dev=kinkax") && outsideSelect.selected === "kinkax" && outsideSelect.detailOutside === "Outside the 3D area", "outside-world listing is fully browsable and its detail states Outside the 3D area", JSON.stringify({ url: outsideSelect.url, selected: outsideSelect.selected, detail: outsideSelect.detailOutside }));
	check(JSON.stringify(outsideSelect.cam.pose) === JSON.stringify(camBeforeOutside.pose) && outsideSelect.worldSelection === null, "selecting kinkax never moves or clamps the camera and sets no world pin", JSON.stringify({ before: camBeforeOutside.pose, after: outsideSelect.cam.pose, selection: outsideSelect.worldSelection }));
	check(Number(outsideSelect.navPinOpacity) < 0.05, "outside-world selection leaves the native pin hidden", String(outsideSelect.navPinOpacity));
	await outsidePage.locator('[data-compare-toggle="kinkax"]').scrollIntoViewIfNeeded();
	await outsidePage.locator('[data-compare-toggle="kinkax"]').click();
	await outsidePage.locator('[data-compare-toggle="hygge"]').scrollIntoViewIfNeeded();
	await outsidePage.locator('[data-compare-toggle="hygge"]').click();
	await outsidePage.waitForTimeout(300);
	await outsidePage.click("[data-compare-open]");
	await outsidePage.waitForTimeout(700);
	await settleCamera(outsidePage);
	const outsideCompare = await outsidePage.evaluate(() => ({
		heads: [...document.querySelectorAll(".cmp-head[data-compare-col]")].map((h) => ({ slug: h.dataset.compareCol, outside: h.querySelector("[data-compare-outside]")?.textContent.trim() ?? null, overflow: (() => { const e = h.querySelector("[data-compare-outside]"); return e ? e.scrollWidth - e.clientWidth : null; })() })),
		pins: [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((p) => p.dataset.slug),
		bus: [...document.querySelectorAll("[data-compare-bus] polyline")].map((p) => p.dataset.compareBusLine),
		headerText: document.querySelector('.cmp-head[data-compare-col="kinkax"]')?.textContent.replace(/\s+/g, " ").trim() ?? "",
	}));
	evidence.outsideCompare = outsideCompare;
	check(outsideCompare.heads.find((h) => h.slug === "kinkax")?.outside === "Outside the 3D area" && outsideCompare.heads.find((h) => h.slug === "kinkax")?.overflow === 0 && /Outside the 3D area/.test(outsideCompare.headerText), "outside-world pick column header states Outside the 3D area without clipping", JSON.stringify(outsideCompare.heads));
	check(outsideCompare.pins.join(",") === "hygge" && outsideCompare.bus.join(",") === "hygge", "outside-world pick has no compare pin and no bus line (only the in-world pick draws)", JSON.stringify({ pins: outsideCompare.pins, bus: outsideCompare.bus }));
	check(outsideErrors.length === 0 && errors.length === 0, "desktop browse/compare runs raise no page errors", JSON.stringify([...errors, ...outsideErrors].slice(0, 3)));
	await outsidePage.close();
	await context.close();
}

// ============================================================ URL, history, sharing, noindex
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
	await context.addInitScript(() => Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } }));
	const page = await context.newPage();
	page.setDefaultTimeout(120000);
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await page.waitForTimeout(500);
	await page.evaluate(() => document.querySelector('[data-compare-toggle="hygge"]').click());
	await page.waitForTimeout(120);
	await page.evaluate(() => document.querySelector('[data-compare-toggle="mayan-view"]').click());
	await page.waitForTimeout(120);
	await page.evaluate(() => document.querySelector('[data-rail-row][data-slug="hygge"] [data-rail-select]').click());
	await page.waitForTimeout(250);
	const stateA = await page.evaluate(() => ({ url: location.search, sel: document.querySelector("[data-explore]").dataset.selected, picks: [...document.querySelectorAll("[data-chip]")].map((e) => e.dataset.chip) }));
	await page.goBack();
	await page.waitForTimeout(250);
	const stateBack = await page.evaluate(() => ({ url: location.search, sel: document.querySelector("[data-explore]").dataset.selected, picks: [...document.querySelectorAll("[data-chip]")].map((e) => e.dataset.chip), checked: [...document.querySelectorAll('[data-rail-row] [aria-pressed="true"]')].map((e) => e.closest("[data-rail-row]").dataset.slug) }));
	await page.goForward();
	await page.waitForTimeout(250);
	const stateForward = await page.evaluate(() => ({ url: location.search, sel: document.querySelector("[data-explore]").dataset.selected, picks: [...document.querySelectorAll("[data-chip]")].map((e) => e.dataset.chip) }));
	await page.goBack();
	await page.waitForTimeout(200);
	await page.goBack();
	await page.waitForTimeout(200);
	await page.goBack();
	await page.waitForTimeout(200);
	const stateCleared = await page.evaluate(() => ({ url: location.search, picks: [...document.querySelectorAll("[data-chip]")].map((e) => e.dataset.chip), trayHidden: document.querySelector("[data-compare-tray]").hidden }));
	check(stateA.sel === "hygge" && stateA.picks.join(",") === "hygge,mayan-view", "URL holds selection + compare set in pick order", JSON.stringify(stateA));
	check(stateBack.sel === "" && stateBack.picks.join(",") === "hygge,mayan-view" && stateBack.checked.join(",") === "hygge,mayan-view", "Back restores the previous selection and keeps the compare set", JSON.stringify(stateBack));
	check(stateForward.sel === "hygge" && stateForward.picks.join(",") === "hygge,mayan-view", "Forward restores selection + compare picks without reordering", JSON.stringify(stateForward));
	check(stateCleared.picks.length === 0 && stateCleared.trayHidden === true && !stateCleared.url.includes("compare="), "Back through the picks clears the compare set, tray and URL", JSON.stringify(stateCleared));

	const shared = await context.newPage();
	shared.setDefaultTimeout(120000);
	await shared.goto(`${base}/explore?city=tulum&compare=hygge,mayan-view`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await shared.waitForTimeout(400);
	const shareState = await shared.evaluate(() => ({
		url: location.search,
		chips: [...document.querySelectorAll("[data-chip]")].map((e) => e.textContent.trim()),
		checked: [...document.querySelectorAll('[data-rail-row] [aria-pressed="true"]')].map((e) => e.closest("[data-rail-row]").dataset.slug),
		trayHidden: document.querySelector("[data-compare-tray]").hidden,
		openDisabled: document.querySelector("[data-compare-open]").disabled,
		robots: document.querySelector('meta[name="robots"]')?.content ?? null,
		compareOpenInitially: document.querySelector("[data-explore]").dataset.compare,
	}));
	check(shareState.chips.join(",") === "1×,2×" && shareState.checked.join(",") === "hygge,mayan-view" && !shareState.trayHidden && !shareState.openDisabled, "shared compare URL restores picks, checked boxes, numbered chips and enabled tray", JSON.stringify(shareState));
	check(shareState.compareOpenInitially === "closed", "compare sheet stays closed on load until the visitor opens it", String(shareState.compareOpenInitially));
	check(/noindex/i.test(shareState.robots ?? ""), "selection/compare URL carries a noindex robots directive", String(shareState.robots));
	const sitemaps = [await fetch(`${base}/sitemap-front.xml`).then((r) => r.text()), await fetch(`${base}/sitemap-listings.xml`).then((r) => r.text()), await fetch(`${base}/sitemap-places.xml`).then((r) => r.text())];
	check(sitemaps.every((xml) => !/compare=|\?dev=|\?selected=/.test(xml)), "selection/compare query URLs never appear in the XML sitemaps", `sitemaps=${sitemaps.length}`);

	const town = await context.newPage();
	town.setDefaultTimeout(120000);
	await town.goto(`${base}/explore?city=playa-del-carmen&compare=hygge,mayan-view`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await town.waitForTimeout(400);
	const townState = await town.evaluate(() => ({
		h1: document.querySelector("h1")?.textContent.trim(),
		chips: [...document.querySelectorAll("[data-chip]")].map((e) => e.textContent.trim()),
		worldLive: document.querySelector("[data-explore]").classList.contains("is-world-live"),
		trayHidden: document.querySelector("[data-compare-tray]").hidden,
	}));
	check(townState.h1 === "Playa del Carmen" && townState.chips.join(",") === "1×,2×" && !townState.trayHidden, "compare picks persist across towns in the URL even where the world is catalogue-only", JSON.stringify(townState));
	await shared.close();
	await town.close();
	await context.close();
}

// ============================================================ ES strings on the same surfaces
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "es-MX", reducedMotion: "reduce" });
	await context.addInitScript(() => Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } }));
	const page = await context.newPage();
	page.setDefaultTimeout(120000);
	await page.goto(`${base}/es/explore?city=tulum&compare=hygge,mayan-view,404-tulum,sands-tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await page.waitForTimeout(500);
	const esBefore = await page.evaluate(() => ({
		lang: document.documentElement.lang,
		tab: [...document.querySelectorAll("button[data-phone-tab]")].map((b) => b.textContent.trim()),
		inView: document.querySelector("[data-rail-inview-label]")?.textContent.trim(),
		list: document.querySelector("[data-rail-ranked-label]")?.textContent.trim(),
		openBtn: document.querySelector("[data-compare-open]")?.textContent.replace(/\s+/g, " ").trim(),
		trayHint: document.querySelector(".tray__hint")?.textContent.trim() || null,
	}));
	await page.evaluate(() => document.querySelector("[data-compare-open]").click());
	await page.waitForTimeout(400);
	const esSheet = await page.evaluate(() => ({
		bar: document.querySelector(".sheet__bar")?.textContent.replace(/\s+/g, " ").trim(),
		diff: document.querySelector("[data-compare-diff]")?.textContent.trim(),
		legend: document.querySelector(".cmp-foot__lg")?.textContent.replace(/\s+/g, " ").trim(),
		close: document.querySelector("[data-compare-close]")?.textContent.trim(),
		ask: document.querySelector("[data-compare-ask]")?.textContent.replace(/\s+/g, " ").trim(),
		groups: [...document.querySelectorAll(".cmp-group b")].map((e) => e.textContent.trim()),
		labels: [...document.querySelectorAll(".cmp-label")].map((e) => e.textContent.trim()),
		marks: [...document.querySelectorAll(".cmp-cell .mark")].map((e) => e.textContent.trim()),
		notPublished: [...document.querySelectorAll(".cmp-cell .cmp-miss")].map((e) => e.textContent.trim()),
		subtitle: document.querySelector("[data-compare-subtitle]")?.textContent,
	}));
	evidence.es = { esBefore, esSheet };
	check(esBefore.lang === "es" && esBefore.inView === "En vista 15" && esBefore.list === "Clasificados · 15" && esBefore.openBtn.includes("Comparar (4)"), "ES explore keeps Spanish rail/controls and compare label", JSON.stringify(esBefore));
	check(/Solo diferencias/.test(esSheet.diff) && /Cerrar \(Esc\)/.test(esSheet.close) && /Preguntar por estos \(4\)/.test(esSheet.ask) && /sin tipo de cambio vigente/i.test(esSheet.subtitle ?? "") && esSheet.groups.includes("PRECIO") && esSheet.groups.includes("UNIDADES"), "ES compare sheet strings are present and localized", JSON.stringify(esSheet));
	check(esSheet.labels.includes("Precio desde") && esSheet.labels.includes("Recámaras") && esSheet.marks.includes("Mínimo · USD") && esSheet.notPublished.includes("No publicado por el desarrollador"), "ES compare rows/marks/missing cells are localized", JSON.stringify({ labels: esSheet.labels.slice(0, 6), marks: esSheet.marks, notPublished: esSheet.notPublished[0] }));
	await context.close();
}

// ============================================================ reduced motion + normal easing
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
	const page = await context.newPage();
	page.setDefaultTimeout(120000);
	await page.goto(`${base}/explore?city=tulum&compare=hygge,mayan-view,404-tulum,sands-tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await waitOpeningDone(page);
	const rmBefore = await page.evaluate(() => ({
		opening: document.querySelector("[data-explore]").dataset.opening,
		sheetTransition: getComputedStyle(document.querySelector("[data-compare-sheet]")).transitionDuration,
		headTransition: getComputedStyle(document.querySelector(".ce__phone-head") ?? document.querySelector(".ce__side")).transitionDuration,
		cam: document.querySelector("[data-explore]").__atlasWorld.getCamera().pose,
	}));
	await page.click("[data-compare-open]");
	await page.waitForTimeout(120);
	const rmOpen = await page.evaluate(() => ({
		open: document.querySelector("[data-explore]").dataset.compare,
		sheetTransition: getComputedStyle(document.querySelector("[data-compare-sheet]")).transitionDuration,
		cam: document.querySelector("[data-explore]").__atlasWorld.getCamera().pose,
		pins: [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].length,
	}));
	await page.keyboard.press("Escape");
	await page.waitForTimeout(120);
	const rmClose = await page.evaluate(() => ({ open: document.querySelector("[data-explore]").dataset.compare, cam: document.querySelector("[data-explore]").__atlasWorld.getCamera().pose }));
	evidence.reducedMotion = { rmBefore, rmOpen, rmClose };
	check(rmBefore.opening !== "running", "prefers-reduced-motion skips the opening shot", String(rmBefore.opening));
	check(rmOpen.open === "open" && rmOpen.pins === 4 && JSON.stringify(rmClose.cam) === JSON.stringify(rmBefore.cam), "prefers-reduced-motion jumps straight to the compare camera and restores it exactly", JSON.stringify({ before: rmBefore.cam, open: rmOpen.cam, after: rmClose.cam }));
	const dur = (v) => Math.max(...String(v).split(",").map((x) => parseFloat(x) || 0));
	check(dur(rmOpen.sheetTransition) <= 0.01, "prefers-reduced-motion removes sheet/strip transitions", rmOpen.sheetTransition);
	await context.close();

	// Normal motion: camera eases (intermediate frame differs from both start and final).
	// Drive the page's rAF queue with a controlled clock so the proof does not depend on
	// software-GL frame pacing (a delayed first frame could otherwise skip every intermediate pose).
	const motionCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
	await motionCtx.addInitScript(pinProbeInit);
	const motionPage = await motionCtx.newPage();
	motionPage.setDefaultTimeout(120000);
	await motionPage.goto(`${base}/explore?city=tulum&compare=hygge,mayan-view,404-tulum,sands-tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(motionPage);
	await motionPage.evaluate(() => { try { document.querySelector("[data-explore]").__atlasWorld?.skipOpening?.(); } catch {} });
	await motionPage.waitForFunction(() => ["done", "held", "interrupted", "started"].includes(document.querySelector("[data-explore]")?.dataset.opening ?? ""), null, { timeout: 120000 }).catch(() => {});
	await settleCamera(motionPage);
	const beforeMotion = await motionPage.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.getCamera().pose);
	const motionFrames = await motionPage.evaluate(() => {
		window.__realRAF = window.requestAnimationFrame.bind(window);
		window.__rafQ = [];
		window.requestAnimationFrame = (cb) => { window.__rafQ.push(cb); return window.__rafQ.length; };
		const pose = () => ({ ...document.querySelector("[data-explore]").__atlasWorld.getCamera().pose });
		const out = [];
		const probes = [];
		const sampleProbe = (label) => {
			try {
				const p = window.__pinProbe();
				const all = [...p.pins, ...p.domOverlay, ...p.bus];
				const errs = all.map((x) => x.err).filter((v) => typeof v === "number");
				probes.push({
					label, ok: p.ok, count: p.pins.length, maxErr: Math.max(0, ...errs),
					domOverlay: p.domOverlay.length, picks: p.pins.filter((x) => x.pick !== null && x.pick !== undefined && x.pick !== "").length,
					bus: p.bus.length, busMaxErr: Math.max(0, ...p.bus.map((x) => x.err ?? 9999)),
					pose: pose(), sel: p.sel,
				});
			} catch (error) { probes.push({ label, ok: false, error: String(error) }); }
		};
		const t0 = performance.now();
		// Click in the same task that captures t0 so the controlled clock can never lag the
		// animation's own start time while software GL stalls between protocol calls.
		document.querySelector("[data-compare-open]").click();
		out.push(pose()); sampleProbe("click");
		const flush = (ts) => { const q = window.__rafQ.splice(0); for (const cb of q) cb(ts); };
		for (const delta of [80, 160, 230, 320, 460, 600]) { flush(t0 + delta); out.push(pose()); sampleProbe("t+" + delta); }
		return { poses: out, probes };
	});
	const frames = motionFrames.poses;
	const frameProbes = motionFrames.probes;
	const finalMotion = await motionPage.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.getCamera().pose);
	const changed = (a, b) => ["x", "y", "z", "headingDeg", "pitchDeg"].some((k) => Math.abs(a[k] - b[k]) > 0.5);
	const intermediate = frames.some((f) => changed(f, beforeMotion) && changed(f, finalMotion));
	const probePoseDistinct = new Set(frameProbes.map((p) => JSON.stringify(Object.values(p.pose ?? {}).map((v) => Math.round(v * 10) / 10)))).size;
	const easedMaxErr = Math.max(0, ...frameProbes.map((p) => p.maxErr ?? 0));
	const easedPicks = Math.max(0, ...frameProbes.map((p) => p.picks ?? 0));
	evidence.motion = { before: beforeMotion, frames, final: finalMotion, probes: frameProbes.map((p) => ({ label: p.label, count: p.count, maxErr: Math.round((p.maxErr ?? 0) * 100) / 100, picks: p.picks, bus: p.bus, busMaxErr: Math.round((p.busMaxErr ?? 0) * 100) / 100, domOverlay: p.domOverlay, sel: p.sel, y: Math.round((p.pose?.y ?? 0) * 10) / 10 })) };
	check(intermediate && changed(beforeMotion, finalMotion), "normal motion eases the compare camera through an intermediate pose to the picked-set framing", `frames=${frames.length} changed=${changed(beforeMotion, finalMotion)} intermediate=${intermediate}`);
	check(frameProbes.length >= 6 && probePoseDistinct >= 4 && easedMaxErr <= MAX_PIN_ERR && easedPicks >= 4 && frameProbes.every((p) => p.ok && p.domOverlay === 0), "eased compare camera move: every sampled frame keeps visible pins and compare bus on the runtime projection (<=1.5px)", JSON.stringify({ frames: frameProbes.length, distinctPoses: probePoseDistinct, maxErr: Math.round(easedMaxErr * 100) / 100, picksMax: easedPicks, worst: frameProbes.slice().sort((a, b) => (b.maxErr ?? 0) - (a.maxErr ?? 0))[0] }));
	await motionCtx.close();
}

// ======================================================================== PHONE 390×844
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US", reducedMotion: "reduce", isMobile: true, hasTouch: true });
	const page = await context.newPage();
	page.setDefaultTimeout(120000);
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	const requests = [];
	page.on("request", (req) => { if (/\/api\/forms/i.test(req.url())) requests.push(req.url()); });

	// S4 Browse: one pick, Hygge selected, half sheet, numbered pin above sheet.
	await page.goto(`${base}/explore?city=tulum&dev=hygge&compare=hygge`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await page.evaluate(() => document.querySelector('button[data-phone-tab="browse"]').click());
	await page.waitForTimeout(700);
	await settleCamera(page);
	const browse = await page.evaluate(() => {
		const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, b: b.bottom }; };
		const pinEl = document.querySelector('#openingPins .aw4-pin.is-pick[data-slug="hygge"]');
		const pb = pinEl?.querySelector(".aw4-pin-num")?.getBoundingClientRect();
		const stage = document.querySelector(".ce__stage").getBoundingClientRect();
		const head = document.querySelector(".ce__phone-head").getBoundingClientRect();
		const tabs = [...document.querySelectorAll("button[data-phone-tab]")].map((b) => ({ name: b.dataset.phoneTab, on: b.classList.contains("on"), selected: b.getAttribute("aria-selected"), disabled: b.disabled, text: b.textContent.replace(/\s+/g, " ").trim() }));
		const rows = [...document.querySelectorAll("[data-rail-row]")];
		return {
			tab: document.querySelector("[data-explore]").dataset.phoneTab, sheet: document.querySelector("[data-explore]").dataset.sheet,
			stage: { top: stage.top, height: stage.height }, head: r(".ce__phone-head"), body: r(".ce__sheet-body"),
			subject: r(".ce__subject"), tabs, rows: rows.length,
			rowHeights: [...new Set(rows.slice(0, 5).map((e) => Math.round(e.getBoundingClientRect().height)))],
			selectedRow: document.querySelector('[data-rail-row][data-slug="hygge"]')?.className,
			summary: [...document.querySelectorAll(".rail .sum__s")].map((e) => e.textContent.replace(/\s+/g, " ").trim()),
			selectedCheck: document.querySelector('[data-compare-toggle="hygge"]')?.getAttribute("aria-pressed"),
			pin: pinEl && pb ? { slug: pinEl.dataset.slug, text: pinEl.querySelector(".aw4-pin-num")?.textContent.trim() ?? "", cx: pb.left + pb.width / 2, cy: pb.top + pb.height / 2, insideStrip: pb.top >= stage.top && pb.bottom <= head.top } : null,
			nativeOpacity: getComputedStyle(document.querySelector("#areaPin")).opacity,
			leader: document.querySelector(".ce__leader")?.getAttribute("data-leader"),
			leaderTargetY: document.querySelector("[data-leader-id]")?.dataset.leaderPoints?.trim().split(/\s+/).pop()?.split(",").map(Number)[1] ?? null,
			overflow: document.documentElement.scrollWidth - innerWidth,
		};
	});
	const projBrowse = await worldProjection(page, ["hygge"]);
	const browsePinCheck = browse.pin && projBrowse.points.hygge ? { dx: Math.abs(browse.pin.cx - projBrowse.points.hygge.x), dy: Math.abs(browse.pin.cy - projBrowse.points.hygge.y) } : null;
	evidence.phoneBrowse = { browse, projBrowse, browsePinCheck };
	check(browse.tab === "browse" && browse.sheet === "open" && Math.abs(browse.head.y - (browse.stage.top + 0.5 * browse.stage.height)) <= 1, "phone Browse: half sheet snaps at 50% of the stage (y≈444)", JSON.stringify({ head: browse.head, stage: browse.stage }));
	check(browse.tabs.find((t) => t.name === "browse")?.on && browse.tabs.find((t) => t.name === "compare")?.disabled && browse.tabs.find((t) => t.name === "compare")?.text.includes("(1)"), "phone Browse tab is active and Compare (1) is disabled below two picks", JSON.stringify(browse.tabs));
	check(browse.rows === 150 && browse.rowHeights.join(",") === "64" && browse.selectedRow.includes("is-sel") && browse.selectedCheck === "true", "phone Browse shows 150 rows at 64px with Hygge selected and checked", JSON.stringify({ rows: browse.rows, heights: browse.rowHeights, selected: browse.selectedRow }));
	check(browse.summary.some((s) => s.includes("USD 335,247")) && browse.summary.some((s) => s.includes("150")) && browse.summary.some((s) => s.includes("31 Dec 2026")), "phone Browse summary strip carries the same real median/total/checked values", JSON.stringify(browse.summary));
	check(browse.pin && browse.pin.text === "1" && browse.pin.insideStrip && browsePinCheck && browsePinCheck.dx <= 2 && browsePinCheck.dy <= 2, "phone Browse: numbered pick pin 1 sits in the visible strip at real projected GPS", JSON.stringify({ pin: browse.pin, proj: projBrowse.points.hygge, check: browsePinCheck }));
	check(browse.nativeOpacity === "0" && browse.leader === "on" && browse.leaderTargetY !== null && Math.abs(browse.leaderTargetY - (browse.head.y - browse.stage.top)) <= 1, "phone Browse leader lands on the sheet top edge and the duplicate native pin stays hidden", JSON.stringify({ native: browse.nativeOpacity, leader: browse.leader, targetY: browse.leaderTargetY, sheetLocal: browse.head.y - browse.stage.top }));
	check(browse.overflow <= 0, "phone Browse: no horizontal overflow", String(browse.overflow));
	check((await belowFloor(page)).length === 0, "phone Browse: no visible text below the 10px floor", JSON.stringify(await belowFloor(page)));
	const browseBodySurface = await surfaceProbe(page, ".ce__sheet-body", 0.5, 0.7);
	const browseHeadSurface = await surfaceProbe(page, ".ce__phone-head", 0.02, 0.45);
	evidence.phoneBrowseSurfaces = { browseBodySurface, browseHeadSurface };
	check(browseBodySurface.found && browseBodySurface.belongs && browseBodySurface.opaque?.alpha >= 0.999 && browseHeadSurface.found && browseHeadSurface.belongs && browseHeadSurface.opaque?.alpha >= 0.999, "phone Browse sheet body and header are fully opaque (alpha 1) with no map lines or world UI visible through them", JSON.stringify({ body: browseBodySurface, head: browseHeadSurface }));
	await shot(page, "phone-s4-browse");

	// Narrow phone sheet handle cycles half -> full -> peek and Space activates the same control;
	// the world stage stays full height through every snap.
	const toggle = await page.locator("[data-explore-sheet-toggle]").boundingBox();
	const snapProbe = () => page.evaluate(() => ({
		snap: document.querySelector("[data-explore]").dataset.snap,
		sheet: document.querySelector("[data-explore]").dataset.sheet,
		expanded: document.querySelector("[data-explore-sheet-toggle]").getAttribute("aria-expanded"),
		bodyHidden: document.querySelector("[data-explore-sheet-body]").hidden ?? null,
		bodyDisplay: getComputedStyle(document.querySelector("[data-explore-sheet-body]")).display,
		headY: Math.round(document.querySelector(".ce__phone-head").getBoundingClientRect().top),
		stageH: Math.round(document.querySelector(".ce__stage").getBoundingClientRect().height),
	}));
	await page.click("[data-explore-sheet-toggle]");
	await page.waitForTimeout(180);
	const fullSnap = await snapProbe();
	await page.keyboard.press("Space");
	await page.waitForTimeout(180);
	const peekSnap = await snapProbe();
	await page.keyboard.press("Space");
	await page.waitForTimeout(180);
	const halfAgain = await snapProbe();
	check(toggle && Math.round(toggle.height) >= 40 && fullSnap.snap === "full" && fullSnap.sheet === "open" && fullSnap.expanded === "true" && fullSnap.headY === Math.round(browse.stage.top) && peekSnap.snap === "peek" && peekSnap.sheet === "closed" && peekSnap.expanded === "false" && peekSnap.bodyHidden === true && peekSnap.bodyDisplay === "none" && halfAgain.snap === "half" && halfAgain.sheet === "open" && halfAgain.expanded === "true" && [fullSnap, peekSnap, halfAgain].every((state) => state.stageH === Math.round(browse.stage.height)), "phone sheet handle is a >=40px target; click/Space cycles half→full→peek→half and leaves the world stage full height", JSON.stringify({ toggle, fullSnap, peekSnap, halfAgain }));

	// S5 Detail: half sheet with the selected pin in the world above, photo, In compare ✓ 1/Pick 1.
	await page.evaluate(() => document.querySelector('button[data-phone-tab="detail"]').click());
	await page.waitForTimeout(500);
	const detail = await page.evaluate(() => {
		const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, b: b.bottom }; };
		const stage = document.querySelector(".ce__stage").getBoundingClientRect();
		const head = document.querySelector(".ce__phone-head").getBoundingClientRect();
		const pins = [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((e) => { const b = e.querySelector(".aw4-pin-num").getBoundingClientRect(); return { slug: e.dataset.slug, top: b.top, bottom: b.bottom, left: Math.round(b.left) }; });
		const img = document.querySelector("[data-listing-detail] [data-detail-hero] img");
		return {
			tab: document.querySelector("[data-explore]").dataset.phoneTab,
			head: r(".ce__phone-head"), body: r(".ce__sheet-body"), detail: r(".ce__detail"),
			auc: { top: head.top - (stage.top + 0.08 * stage.height) },
			title: document.querySelector("[data-listing-detail] .ld__title")?.textContent.trim(),
			addLabel: document.querySelector("[data-compare-add] [data-compare-add-label]")?.textContent.trim(),
			pick: document.querySelector("[data-compare-add] [data-compare-pick]")?.textContent.trim(),
			addPressed: document.querySelector("[data-compare-add]")?.getAttribute("aria-pressed"),
			hero: img ? { src: img.currentSrc || img.src, loaded: img.complete && img.naturalWidth > 0, rect: img.getBoundingClientRect().toJSON() } : null,
			pins, stripBottom: head.top,
			tabs: [...document.querySelectorAll("button[data-phone-tab]")].map((b) => ({ name: b.dataset.phoneTab, on: b.classList.contains("on"), disabled: b.disabled })),
			overflow: document.documentElement.scrollWidth - innerWidth,
		};
	});
	evidence.phoneDetail = detail;
	check(detail.tab === "detail" && Math.abs(detail.head.y - (browse.stage.top + 0.5 * browse.stage.height)) <= 1 && Math.abs(detail.head.h + detail.body.h - browse.stage.height * 0.5) <= 1, "phone Detail: half-height sheet (400px) opens at 50% (y≈444) with the world above", JSON.stringify({ head: detail.head, body: detail.body }));
	check(detail.title === "Hygge" && detail.addLabel === "In compare ✓ 1" && detail.pick === "Pick 1" && detail.addPressed === "true", "phone Detail shows listing detail and In compare ✓ 1 / Pick 1 synced", JSON.stringify({ title: detail.title, addLabel: detail.addLabel, pick: detail.pick }));
	check(detail.hero && detail.hero.loaded && detail.hero.rect.width > 100, "phone Detail shows the real listing photo (media fixture) when published", JSON.stringify(detail.hero));
	check(detail.pins.length === 1 && detail.pins[0].slug === "hygge" && detail.pins[0].top >= browse.stage.top && detail.pins[0].bottom <= detail.stripBottom, "phone Detail: selected Hygge pin stays anchored in the visible world above the half sheet", JSON.stringify({ pins: detail.pins, stripTop: browse.stage.top, stripBottom: detail.stripBottom }));
	check(detail.overflow <= 0, "phone Detail: no horizontal overflow", String(detail.overflow));
	check((await belowFloor(page)).length === 0, "phone Detail: no visible text below the 10px floor", JSON.stringify(await belowFloor(page)));
	await shot(page, "phone-s5-detail");

	// Phone Browse: overview -> tick picks -> Compare tab -> Esc restores the pre-compare pose.
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await waitOpeningDone(page);
	await page.evaluate(() => document.querySelector('button[data-phone-tab="browse"]')?.click());
	await page.waitForTimeout(400);
	await settleCamera(page);
	for (const slug of ["hygge", "mayan-view"]) {
		const toggle = page.locator(`[data-compare-toggle="${slug}"]`);
		await toggle.scrollIntoViewIfNeeded();
		await toggle.click();
		await page.waitForTimeout(250);
	}
	await settleCamera(page);
	const phonePreCompare = await page.evaluate(() => ({
		pose: document.querySelector("[data-explore]").__atlasWorld.getCamera().pose,
		tab: document.querySelector("[data-explore]").dataset.phoneTab,
	}));
	await page.evaluate(() => document.querySelector('button[data-phone-tab="compare"]').click());
	await page.waitForTimeout(700);
	await settleCamera(page);
	const phoneCompareOpen = await page.evaluate(() => ({
		pose: document.querySelector("[data-explore]").__atlasWorld.getCamera().pose,
		tab: document.querySelector("[data-explore]").dataset.phoneTab,
	}));
	await page.keyboard.press("Escape");
	await page.waitForTimeout(350);
	await settleCamera(page);
	const phonePostEsc = await page.evaluate(() => ({
		pose: document.querySelector("[data-explore]").__atlasWorld.getCamera().pose,
		tab: document.querySelector("[data-explore]").dataset.phoneTab,
	}));
	const phonePoseDelta = (a, b) => ({
		world: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
		angle: Math.max(Math.abs(((a.headingDeg - b.headingDeg + 540) % 360) - 180), Math.abs(a.pitchDeg - b.pitchDeg)),
	});
	const phoneRestoreDelta = phonePoseDelta(phonePreCompare.pose, phonePostEsc.pose);
	evidence.phoneCompareRestore = { phonePreCompare, phoneCompareOpen, phonePostEsc, phoneRestoreDelta };
	check(phoneCompareOpen.tab === "compare" && phonePreCompare.tab === "browse" && phonePostEsc.tab === "browse" && phoneRestoreDelta.world <= 0.01 && phoneRestoreDelta.angle <= 0.1, "phone Browse: Esc from Compare restores the pre-compare pose within 0.01 world units and 0.1°", JSON.stringify({ before: phonePreCompare.pose, compare: phoneCompareOpen.pose, after: phonePostEsc.pose, delta: phoneRestoreDelta }));
	await context.close();

	// S6 Compare: half sheet, 4 picks, 2 columns, pager/swipe, sticky Ask.
	const c2 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US", reducedMotion: "reduce", isMobile: true, hasTouch: true });
	const p2 = await c2.newPage();
	p2.setDefaultTimeout(120000);
	const errors2 = [];
	p2.on("pageerror", (error) => errors2.push(String(error)));
	await p2.goto(`${base}/explore?city=tulum&compare=hygge,mayan-view,404-tulum,sands-tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(p2);
	await waitOpeningDone(p2);
	await p2.evaluate(() => document.querySelector('button[data-phone-tab="compare"]').click());
	await p2.waitForTimeout(700);
	await settleCamera(p2);
	const compare = await p2.evaluate(() => {
		const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, b: b.bottom }; };
		const stage = document.querySelector(".ce__stage").getBoundingClientRect();
		const head = document.querySelector(".ce__phone-head").getBoundingClientRect();
		const pins = [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((e) => { const b = e.querySelector(".aw4-pin-num").getBoundingClientRect(); return { slug: e.dataset.slug, pick: Number(e.dataset.pick), text: e.querySelector(".aw4-pin-num")?.textContent.trim() ?? "", cx: b.left + b.width / 2, cy: b.top + b.height / 2, insideStrip: b.top >= stage.top && b.bottom <= head.top }; });
		const pair = document.querySelector(".p-pair");
		const isVisible = (el) => {
			if (!el) return false;
			const b = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			return b.width > 0 && b.height > 0 && cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0;
		};
		const chromeState = Object.fromEntries(["view-city", "view-neighbourhood", "view-listing", "btn-fly", "btn-reset", "compass", "btn-nav"].map((id) => [id, isVisible(document.getElementById(id))]));
		const controlsEl = document.querySelector(".aw4-root #controls");
		const visibleButtons = [...document.querySelectorAll(".aw4-root #controls button, .aw4-root #mapTools button")].filter(isVisible).map((el) => {
			const b = el.getBoundingClientRect();
			return { id: el.id || el.dataset.view || el.textContent.trim(), x: b.x, y: b.y, right: b.right, bottom: b.bottom, w: b.width, h: b.height };
		});
		const pinBoxes = [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((el) => {
			const b = el.querySelector(".aw4-pin-num").getBoundingClientRect();
			return { slug: el.dataset.slug, left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: b.width, h: b.height };
		});
		const overlaps = [];
		for (const p of pinBoxes) for (const c of visibleButtons) if (p.left < c.right && p.right > c.x && p.top < c.bottom && p.bottom > c.y) overlaps.push({ pin: p.slug, control: c.id });
		const worldChrome = {
			controlsDisplay: controlsEl ? getComputedStyle(controlsEl).display : null,
			state: chromeState,
			visibleButtons,
			overlaps,
			pinBoxes,
			pinsInStrip: pinBoxes.every((b) => b.top >= stage.top && b.bottom <= head.top),
		};
		return {
			tab: document.querySelector("[data-explore]").dataset.phoneTab,
			stage: { top: stage.top, height: stage.height }, head: r(".ce__phone-head"), body: r(".ce__sheet-body"),
			stripH: head.top - stage.top,
			compbar: r(".p-compbar"), cmp: r(".p-cmp"), cta: r(".p-cta"),
			cols: pair ? getComputedStyle(pair).gridTemplateColumns : null,
			pairNames: [...document.querySelectorAll("[data-phone-pair-name]")].map((e) => e.textContent.trim()),
			pager: document.querySelector("[data-phone-range]")?.textContent.trim(),
			prevDisabled: document.querySelector("[data-phone-prev]")?.disabled,
			nextDisabled: document.querySelector("[data-phone-next]")?.disabled,
			marks: [...document.querySelectorAll(".p-cell .mark")].map((e) => e.textContent.trim()),
			earliest: /Earliest/i.test(document.querySelector(".p-phone-compare-inner")?.textContent ?? ""),
			missing: [...document.querySelectorAll(".p-cell .cmp-miss")].map((e) => e.textContent.trim()),
			priceNote: document.querySelector(".p-wide")?.textContent.replace(/\s+/g, " ").trim(),
			ctaText: document.querySelector("[data-phone-ask]")?.textContent.replace(/\s+/g, " ").trim(),
			tabs: [...document.querySelectorAll("button[data-phone-tab]")].map((b) => ({ name: b.dataset.phoneTab, on: b.classList.contains("on"), text: b.textContent.replace(/\s+/g, " ").trim() })),
			pins, stripBottom: head.top,
			worldChrome,
			overflow: document.documentElement.scrollWidth - innerWidth,
		};
	});
	const projCompare = await worldProjection(p2, PICK_SLUGS);
	const phonePinChecks = compare.pins.map((pin) => {
		const p = projCompare.points[pin.slug];
		return { slug: pin.slug, pick: pin.pick, dx: p ? Math.abs(pin.cx - p.x) : 999, dy: p ? Math.abs(pin.cy - p.y) : 999, inside: pin.insideStrip };
	});
	evidence.phoneCompare = { compare, projCompare, phonePinChecks };
	check(compare.tab === "compare" && Math.abs(compare.head.y - (compare.stage.top + 0.5 * compare.stage.height)) <= 1, "phone Compare: half-height sheet with a 50% world strip snaps at y≈444", JSON.stringify({ head: compare.head, stage: compare.stage }));
	check(compare.tabs.find((t) => t.name === "compare")?.on && compare.tabs.find((t) => t.name === "compare")?.text.includes("(4)"), "phone Compare tab is active and carries Compare (4)", JSON.stringify(compare.tabs));
	check(compare.pins.length === 4 && phonePinChecks.every((p) => p.dx <= 2 && p.dy <= 2) && phonePinChecks.every((p) => p.inside), `phone Compare strip shows all four numbered pins at real projected GPS inside the visible ${Math.round(compare.stripH)}px strip`, JSON.stringify(phonePinChecks));
	check(compare.cols && compare.cols.split(" ").length === 2 && compare.cols.split(" ").every((c) => Math.abs(parseFloat(c) - 178) <= 1), "phone Compare uses two equal 178px value columns", String(compare.cols));
	check(compare.pairNames.join("|") === "1 Hygge|2 Mayan View" && compare.pager === "1–2 of 4" && compare.prevDisabled === true && compare.nextDisabled === false, "phone Compare starts at pair 1–2 of 4 with working pager bounds", JSON.stringify({ names: compare.pairNames, pager: compare.pager, prev: compare.prevDisabled, next: compare.nextDisabled }));
	check(compare.marks.length === 1 && compare.marks[0] === "Lowest · USD" && !compare.earliest && compare.missing.every((m) => m === "Not published by the developer") && compare.missing.length > 0, "phone Compare marks: Lowest · USD only, no Earliest, honest missing cells", JSON.stringify({ marks: compare.marks, earliest: compare.earliest, missing: compare.missing.length }));
	check(/Pair 1–2 are both USD; nothing is converted\./.test(compare.priceNote ?? "") && /snapshot 14 Dec 2026/.test(compare.priceNote ?? ""), "phone Compare currency caveat names pair 1–2 USD and the FX snapshot date", String(compare.priceNote));
	check(compare.ctaText === "Ask about these (4)" && Math.abs(compare.cta.b - 844) <= 1 && Math.round(compare.cta.h) === 57 && Math.abs(compare.cta.y - compare.cmp.b) <= 1, "phone Ask about these (4) CTA is pinned to the bottom of the compare sheet", JSON.stringify({ cta: compare.cta, cmp: compare.cmp, text: compare.ctaText }));
	check(compare.overflow <= 0, "phone Compare: no horizontal overflow", String(compare.overflow));
	check((await belowFloor(p2)).length === 0, "phone Compare: no visible text below the 10px floor", JSON.stringify(await belowFloor(p2)));
	const comparedChrome = compare.worldChrome;
	check(comparedChrome.controlsDisplay === "none" && !comparedChrome.state["view-city"] && !comparedChrome.state["view-neighbourhood"] && !comparedChrome.state["view-listing"] && !comparedChrome.state["btn-fly"] && !comparedChrome.state["btn-reset"] && comparedChrome.state.compass === true, "phone Compare hides level chips, Aerial tour and Reset while keeping the compass visible", JSON.stringify({ display: comparedChrome.controlsDisplay, state: comparedChrome.state }));
	check(comparedChrome.overlaps.length === 0 && comparedChrome.pinsInStrip && phonePinChecks.filter((p) => projCompare.points[p.slug]).every((p) => p.inside), "phone Compare fits every in-extent pick inside the visible strip with no pin intersecting any visible world control", JSON.stringify({ overlaps: comparedChrome.overlaps, visible: comparedChrome.visibleButtons, pins: comparedChrome.pinBoxes, checks: phonePinChecks }));
	const compareBodySurface = await surfaceProbe(p2, ".ce__sheet-body", 0.5, 0.55);
	const compareHeadSurface = await surfaceProbe(p2, ".ce__phone-head", 0.02, 0.45);
	evidence.phoneCompareSurfaces = { compareBodySurface, compareHeadSurface };
	check(compareBodySurface.found && compareBodySurface.belongs && compareBodySurface.opaque?.alpha >= 0.999 && compareHeadSurface.found && compareHeadSurface.belongs && compareHeadSurface.opaque?.alpha >= 0.999, "phone Compare sheet body and header are fully opaque (alpha 1) with no map lines or world UI visible through them", JSON.stringify({ body: compareBodySurface, head: compareHeadSurface }));
	await shot(p2, "phone-s6-compare");

	// Pager + swipe.
	await p2.evaluate(() => document.querySelector("[data-phone-next]").click());
	await p2.waitForTimeout(180);
	const pagerNext = await p2.evaluate(() => ({ range: document.querySelector("[data-phone-range]").textContent.trim(), names: [...document.querySelectorAll("[data-phone-pair-name]")].map((e) => e.textContent.trim()), prev: document.querySelector("[data-phone-prev]").disabled, next: document.querySelector("[data-phone-next]").disabled, marks: [...document.querySelectorAll(".p-cell .mark")].map((e) => e.textContent.trim()), earliest: /Earliest/i.test(document.querySelector(".p-phone-compare-inner")?.textContent ?? ""), note: document.querySelector(".p-wide")?.textContent.replace(/\s+/g, " ").trim() }));
	check(pagerNext.range === "3–4 of 4" && pagerNext.names.join("|") === "3 404 Tulum|4 Sands Tulum" && pagerNext.prev === false && pagerNext.next === true, "phone pager next moves to pair 3–4 of 4 and flips bounds", JSON.stringify(pagerNext));
	check(pagerNext.marks.includes("Lowest / m² · USD") && !pagerNext.marks.some((m) => /Earliest/i.test(m)) && !pagerNext.earliest && /Pair 3–4 mix currencies; nothing is converted\./.test(pagerNext.note ?? ""), "phone pair 3–4 keeps Lowest / m² · USD, no Earliest, and states mixed currencies without conversion", JSON.stringify({ marks: pagerNext.marks, note: pagerNext.note }));
	await p2.evaluate(() => {
		const c = document.querySelector("[data-phone-cmp]");
		const r = c.getBoundingClientRect();
		for (const [type, x] of [["pointerdown", 100], ["pointerup", 310]]) c.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: r.top + 120, pointerId: 1 }));
	});
	await p2.waitForTimeout(180);
	const swipeBack = await p2.evaluate(() => ({ range: document.querySelector("[data-phone-range]").textContent.trim(), names: [...document.querySelectorAll("[data-phone-pair-name]")].map((e) => e.textContent.trim()) }));
	await p2.evaluate(() => {
		const c = document.querySelector("[data-phone-cmp]");
		const r = c.getBoundingClientRect();
		for (const [type, x] of [["pointerdown", 310], ["pointerup", 100]]) c.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: r.top + 120, pointerId: 1 }));
	});
	await p2.waitForTimeout(180);
	const swipeNext = await p2.evaluate(() => ({ range: document.querySelector("[data-phone-range]").textContent.trim(), names: [...document.querySelectorAll("[data-phone-pair-name]")].map((e) => e.textContent.trim()) }));
	check(swipeBack.range === "1–2 of 4" && swipeNext.range === "3–4 of 4", "phone pair pager swipes right to previous pair and left to next pair", JSON.stringify({ back: swipeBack, next: swipeNext }));

	// Phone Ask composer -> local test sink.
	await p2.evaluate(() => document.querySelector("[data-phone-ask]").click());
	await p2.waitForTimeout(200);
	const phoneAsk = await p2.evaluate(() => ({
		visible: !document.querySelector("[data-compare-enq]").hidden,
		title: document.querySelector("[data-compare-enq-title]")?.textContent.trim(),
		input: document.querySelector('[data-compare-enq] input[name="picks"]')?.value ?? null,
		mode: document.querySelector("[data-compare-enq] [data-enquiry]")?.dataset.enquiryMode ?? document.querySelector("[data-compare-enq] [data-enquiry-form]")?.dataset.enquiryMode ?? null,
		rect: document.querySelector(".ce__enq-card")?.getBoundingClientRect().toJSON() ?? null,
	}));
	await p2.fill("[data-compare-enq] input[name=email]", "phone-proof@example.test");
	const req2 = requests.length;
	await p2.click("[data-compare-enq] [data-enquiry-submit]");
	await p2.waitForTimeout(300);
	const phoneAskSubmit = await p2.evaluate(() => document.querySelector("[data-compare-enq] [data-enquiry-status]")?.textContent.trim() ?? "");
	check(phoneAsk.visible && phoneAsk.title === "Ask about these (4)" && phoneAsk.input === PICK_SLUGS.join(",") && phoneAsk.mode === "no-send", "phone sticky Ask opens the prefilled EnquiryForm in local no-send mode", JSON.stringify(phoneAsk));
	check(/not connected|Nothing is sent/i.test(phoneAskSubmit) && requests.length === req2, "phone enquiry submits to the local test sink only (no network request)", JSON.stringify({ status: phoneAskSubmit, requests: requests.length - req2 }));
	await p2.keyboard.press("Escape");
	await p2.waitForTimeout(150);
	check(await p2.evaluate(() => document.querySelector("[data-compare-enq]").hidden), "phone Escape closes the enquiry composer without leaving the compare tab", "");

	// Phone outside-world pair note.
	await p2.goto(`${base}/explore?city=tulum&compare=kinkax,hygge`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(p2);
	await waitOpeningDone(p2);
	await p2.evaluate(() => document.querySelector('button[data-phone-tab="compare"]').click());
	await p2.waitForTimeout(500);
	const phoneOutside = await p2.evaluate(() => ({
		pairs: [...document.querySelectorAll("[data-phone-pair-name]")].map((e) => e.textContent.trim()),
		outside: [...document.querySelectorAll("[data-compare-outside]")].map((e) => e.textContent.trim()),
		pins: [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((e) => e.dataset.slug),
	}));
	check(phoneOutside.pairs.join("|") === "1 Kinkax|2 Hygge" && phoneOutside.outside.includes("Outside the 3D area") && phoneOutside.pins.join(",") === "hygge", "phone Compare names the outside-world pick Outside the 3D area and draws no pin for it", JSON.stringify(phoneOutside));
	check(errors.length === 0 && errors2.length === 0, "phone browse/detail/compare runs raise no page errors", JSON.stringify([...errors, ...errors2].slice(0, 3)));
	await c2.close();
}

// ======================================== PIN PROJECTION ZOOM SWEEP (one live pin system)
// Lead contract: over a live world there is ONE pin system tied to the runtime every frame.
// Every visible pin (all runtime scene pins, numbered compare picks, selection pin, leader rim
// and compare bus) must sit on the runtime's own projection of its listing anchor within 1.5 px
// while wheel, pinch (touch at 390), right-drag orbit and the eased camera move the view.
evidence.pinSweep = { maxAllowedPx: MAX_PIN_ERR };
{
	// ---------------------------------------------------- desktop 1440 /explore
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
	await ctx.addInitScript(pinProbeInit);
	const page = await ctx.newPage();
	page.setDefaultTimeout(180000);
	const errs = [];
	page.on("pageerror", (error) => errs.push(String(error)));
	await page.goto(`${base}/explore?city=tulum&compare=hygge,mayan-view,404-tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await waitOpeningDone(page);
	await settleCamera(page);
	await pauseRaf(page);

	// Default world pins: all visible native pins on the runtime projection.
	const defaultBucket = newSweepBucket("desktop:/explore/default");
	addSweepProbe(defaultBucket, "default", await pinProbe(page));
	assertSweep("desktop /explore: default world pins sit on the runtime projection (<=1.5px) with no page overlay", defaultBucket, { picks: 3 });

	// Rail-row hover highlights that listing's runtime pin (and it stays on its projection).
	const exploreHoverSlug = (await visiblePinSlug(page)) ?? "mayan-view";
	await page.locator(`[data-rail-row][data-slug="${exploreHoverSlug}"]`).first().scrollIntoViewIfNeeded();
	await page.hover(`[data-rail-row][data-slug="${exploreHoverSlug}"]`);
	await frameTick(page);
	const hoverProbe = await pinProbe(page);
	const hoverEl = await page.evaluate((slug) => {
		const el = document.querySelector(`#openingPins .aw4-pin[data-slug="${CSS.escape(slug)}"]`);
		if (!el) return null;
		return { slug, hot: el.classList.contains("is-hot"), visible: el.style.visibility !== "hidden" && Number(el.style.opacity || 0) > 0.05 };
	}, exploreHoverSlug);
	const hoverPin = hoverProbe.pins.find((p) => p.kind === "native" && p.slug === exploreHoverSlug);
	check(Boolean(hoverEl && hoverEl.hot && hoverEl.visible && hoverPin && hoverPin.err <= MAX_PIN_ERR), "desktop /explore: rail-row hover highlights the runtime pin on its projection (<=1.5px)", JSON.stringify({ hot: hoverEl?.hot, visible: hoverEl?.visible, pin: hoverPin ? { err: Math.round(hoverPin.err * 100) / 100, height: hoverPin.height } : null }));
	await page.mouse.move(8, 8);

	// Three listings (including compare picks), camera steps City -> Neighbourhood -> Listing,
	// free wheel zoom across the full 32-3600 m range and right-drag rotation.
	const browseBucket = newSweepBucket("desktop:/explore/three-listings");
	const rotationChecks = [];
	for (const slug of ["hygge", "mayan-view", "404-tulum"]) {
		await page.evaluate((s) => document.querySelector(`[data-rail-row][data-slug="${CSS.escape(s)}"] [data-rail-select]`)?.click(), slug);
		await settleSweep(page);
		for (const view of ["city", "neighbourhood", "listing"]) {
			await page.evaluate((v) => document.querySelector(`#view-${v}`)?.click(), view);
			await settleSweep(page);
			addSweepProbe(browseBucket, `${slug}:${view}:base`, await pinProbe(page));
			const wheel = await runWheelSweep(page, browseBucket, `${slug}:${view}`, slug);
			const orbit = await runOrbitDrag(page, browseBucket, `${slug}:${view}`, slug);
			rotationChecks.push({ slug, view, headingDelta: orbit.headingDelta, yFrom: Math.round(wheel.before.y * 10) / 10, yIn: Math.round(wheel.after.y * 10) / 10, stepsIn: wheel.stepsIn, stepsOut: wheel.stepsOut });
		}
	}
	const browseResult = assertSweep("desktop /explore: 3 listings × City→Neighbourhood→Listing, wheel zoom 32–3600 m and drag-rotation keep every visible pin, selection pin and leader rim on the runtime projection (<=1.5px)", browseBucket, { range: true, leader: true, picks: 3 });
	check(rotationChecks.length === 9 && rotationChecks.every((r) => r.headingDelta >= 5), "desktop /explore: right-drag rotation changes heading at every listing and view step", JSON.stringify(rotationChecks));

	// Compare strip: picks are the runtime's numbered scene pins; bus H/V lines start on them.
	await page.evaluate(() => document.querySelector("[data-compare-open]")?.click());
	await settleSweep(page);
	const comparePickInfo = await page.evaluate(() => ({
		picks: [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((el) => ({ pick: Number(el.dataset.pick), slug: el.dataset.slug, text: el.querySelector(".aw4-pin-num")?.textContent.trim() ?? "" })).sort((a, b) => a.pick - b.pick),
		legacyDomPins: document.querySelectorAll("[data-compare-pins] .pin").length,
		busLines: document.querySelectorAll("[data-compare-bus] polyline").length,
	}));
	check(comparePickInfo.picks.map((p) => `${p.pick}:${p.slug}:${p.text}`).join(",") === "1:hygge:1,2:mayan-view:2,3:404-tulum:3" && comparePickInfo.legacyDomPins === 0, "desktop /explore compare strip: picks are numbered on the runtime's own scene pins (no duplicate DOM pin overlay)", JSON.stringify(comparePickInfo));
	const compareBucket = newSweepBucket("desktop:/explore/compare");
	addSweepProbe(compareBucket, "compare:fit", await pinProbe(page));
	const compareWheel = await runWheelSweep(page, compareBucket, "compare", "hygge");
	const compareOrbit = await runOrbitDrag(page, compareBucket, "compare", "hygge");
	assertSweep("desktop /explore compare strip: numbered pins and H/V bus lines follow the runtime projection through wheel zoom 32–3600 m and rotation (<=1.5px)", compareBucket, { range: true, bus: true, busCount: 3, picks: 3 });
	check(compareOrbit.headingDelta >= 5, "desktop /explore compare strip: drag-rotation changes heading while the sheet stays open", JSON.stringify({ headingDelta: compareOrbit.headingDelta, stepsIn: compareWheel.stepsIn, stepsOut: compareWheel.stepsOut }));
	evidence.pinSweep.desktopExplore = {
		default: finishSweepBucket(defaultBucket),
		hover: { hot: hoverEl?.hot, pinErr: hoverPin ? Math.round(hoverPin.err * 100) / 100 : null },
		threeListings: browseResult,
		rotations: rotationChecks,
		compare: finishSweepBucket(compareBucket),
		comparePickInfo,
	};
	check(errs.length === 0, "desktop /explore pin sweep raises no page errors", JSON.stringify(errs.slice(0, 3)));
	await ctx.close();
}
{
	// ---------------------------------------------------- desktop 1440 /
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
	await ctx.addInitScript(pinProbeInit);
	const page = await ctx.newPage();
	page.setDefaultTimeout(180000);
	const errs = [];
	page.on("pageerror", (error) => errs.push(String(error)));
	await page.goto(`${base}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await waitOpeningDone(page);
	await settleCamera(page);
	await pauseRaf(page);

	const homeDefault = newSweepBucket("desktop:/:default");
	addSweepProbe(homeDefault, "default", await pinProbe(page));
	assertSweep("desktop /: default world pins sit on the runtime projection (<=1.5px) with no page overlay", homeDefault, {});

	const homeHoverSlug = (await visiblePinSlug(page)) ?? "hygge";
	await page.locator(`[data-rail-row][data-slug="${homeHoverSlug}"]`).first().scrollIntoViewIfNeeded();
	await page.hover(`[data-rail-row][data-slug="${homeHoverSlug}"]`);
	await frameTick(page);
	const homeHoverProbe = await pinProbe(page);
	const homeHoverEl = await page.evaluate((slug) => {
		const el = document.querySelector(`#openingPins .aw4-pin[data-slug="${CSS.escape(slug)}"]`);
		return el ? { slug, hot: el.classList.contains("is-hot"), visible: el.style.visibility !== "hidden" && Number(el.style.opacity || 0) > 0.05 } : null;
	}, homeHoverSlug);
	const homeHoverPin = homeHoverProbe.pins.find((p) => p.kind === "native" && p.slug === homeHoverSlug);
	check(Boolean(homeHoverEl && homeHoverEl.hot && homeHoverEl.visible && homeHoverPin && homeHoverPin.err <= MAX_PIN_ERR), "desktop /: rail-row hover highlights the runtime pin on its projection (<=1.5px)", JSON.stringify({ hot: homeHoverEl?.hot, visible: homeHoverEl?.visible, err: homeHoverPin ? Math.round(homeHoverPin.err * 100) / 100 : null }));
	await page.mouse.move(8, 8);

	await page.evaluate(() => document.querySelector('[data-rail-row][data-slug="hygge"] [data-rail-select]')?.click());
	await settleSweep(page);
	const homeSelected = newSweepBucket("desktop:/:selected");
	const homeRotations = [];
	for (const view of ["city", "neighbourhood", "listing"]) {
		await page.evaluate((v) => document.querySelector(`#view-${v}`)?.click(), view);
		await settleSweep(page);
		addSweepProbe(homeSelected, `selected:${view}:base`, await pinProbe(page));
		if (view === "listing" || view === "city") {
			await runWheelSweep(page, homeSelected, `selected:${view}`, "hygge");
			const orbit = await runOrbitDrag(page, homeSelected, `selected:${view}`, "hygge");
			homeRotations.push({ view, headingDelta: orbit.headingDelta });
		}
	}
	const homeSelectedResult = assertSweep("desktop /: selected pin and leader rim follow the runtime projection across City→Neighbourhood→Listing and wheel zoom 32–3600 m (<=1.5px)", homeSelected, { range: true, leader: true });
	check(homeRotations.length === 2 && homeRotations.every((r) => r.headingDelta >= 5), "desktop /: drag-rotation changes heading while a listing is selected", JSON.stringify(homeRotations));

	// Compare strip on home: add the three picks and open Compare.
	for (const slug of ["hygge", "mayan-view", "404-tulum"]) {
		await page.evaluate((s) => document.querySelector(`[data-compare-toggle="${CSS.escape(s)}"]`)?.click(), slug);
		await settleSweep(page);
	}
	await page.evaluate(() => document.querySelector("[data-compare-open]")?.click());
	await settleSweep(page);
	const homeCompareBucket = newSweepBucket("desktop:/:compare");
	addSweepProbe(homeCompareBucket, "compare:fit", await pinProbe(page));
	await runWheelSweep(page, homeCompareBucket, "compare", "hygge");
	await runOrbitDrag(page, homeCompareBucket, "compare", "hygge");
	assertSweep("desktop / compare strip: numbered runtime pins and bus lines follow the runtime projection through wheel zoom 32–3600 m and rotation (<=1.5px)", homeCompareBucket, { range: true, bus: true, busCount: 3, picks: 3 });
	evidence.pinSweep.desktopHome = {
		default: finishSweepBucket(homeDefault),
		hover: { hot: homeHoverEl?.hot, pinErr: homeHoverPin ? Math.round(homeHoverPin.err * 100) / 100 : null },
		selected: homeSelectedResult,
		rotations: homeRotations,
		compare: finishSweepBucket(homeCompareBucket),
	};
	check(errs.length === 0, "desktop / pin sweep raises no page errors", JSON.stringify(errs.slice(0, 3)));
	await ctx.close();
}
{
	// ---------------------------------------------------- phone 390 /explore: Browse, Detail, Compare
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US", reducedMotion: "reduce", isMobile: true, hasTouch: true });
	await ctx.addInitScript(pinProbeInit);
	const page = await ctx.newPage();
	page.setDefaultTimeout(180000);
	const errs = [];
	page.on("pageerror", (error) => errs.push(String(error)));
	await page.goto(`${base}/explore?city=tulum&dev=hygge&compare=hygge`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await waitOpeningDone(page);
	await page.evaluate(() => document.querySelector('button[data-phone-tab="browse"]')?.click());
	await page.waitForTimeout(500);
	await settleCamera(page);
	await pauseRaf(page);

	const phoneBrowseBucket = newSweepBucket("phone:/explore/browse");
	addSweepProbe(phoneBrowseBucket, "browse:base", await pinProbe(page));
	const pinchBrowse = await runPinchSweep(page, phoneBrowseBucket, "browse", "hygge");
	const phoneBrowseResult = assertSweep("phone /explore Browse: selected numbered pin and leader rim follow the runtime projection through touch pinch zoom 32–3600 m (<=1.5px)", phoneBrowseBucket, { range: true, leader: true, picks: 1 });
	check(pinchBrowse.headingDelta >= 5, "phone /explore Browse: two-finger twist at 390 changes heading", JSON.stringify({ headingDelta: pinchBrowse.headingDelta }));

	// Detail tab: 92% sheet, selected pin stays projected (behind the sheet), pinch range still exact.
	await page.evaluate(() => document.querySelector('button[data-phone-tab="detail"]')?.click());
	await settleSweep(page);
	const phoneDetailBucket = newSweepBucket("phone:/explore/detail");
	addSweepProbe(phoneDetailBucket, "detail:base", await pinProbe(page));
	await runPinchSweep(page, phoneDetailBucket, "detail", "hygge");
	const phoneDetailResult = assertSweep("phone /explore Detail: selected pinned listing keeps its runtime projection through touch pinch zoom 32–3600 m (<=1.5px)", phoneDetailBucket, { range: true, picks: 1 });

	// Compare tab: numbered picks in the strip, pinch zoom and twist.
	await page.goto(`${base}/explore?city=tulum&compare=hygge,mayan-view,404-tulum`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await waitOpeningDone(page);
	await page.evaluate(() => document.querySelector('button[data-phone-tab="compare"]')?.click());
	await page.waitForTimeout(500);
	await settleCamera(page);
	await pauseRaf(page);
	const phoneCompareInfo = await page.evaluate(() => ({
		picks: [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((el) => `${el.dataset.pick}:${el.dataset.slug}`).sort(),
		legacyDomPins: document.querySelectorAll("[data-compare-pins] .pin").length,
	}));
	check(phoneCompareInfo.picks.sort().join(",") === "1:hygge,2:mayan-view,3:404-tulum" && phoneCompareInfo.legacyDomPins === 0, "phone /explore Compare: picks are numbered on the runtime's own pins with no duplicate DOM overlay", JSON.stringify(phoneCompareInfo));
	const phoneCompareBucket = newSweepBucket("phone:/explore/compare");
	addSweepProbe(phoneCompareBucket, "compare:base", await pinProbe(page));
	const pinchCompare = await runPinchSweep(page, phoneCompareBucket, "compare", "hygge");
	const phoneCompareResult = assertSweep("phone /explore Compare: numbered pins in the strip follow the runtime projection through touch pinch zoom 32–3600 m (<=1.5px)", phoneCompareBucket, { range: true, picks: 3 });
	check(pinchCompare.headingDelta >= 5, "phone /explore Compare: two-finger twist at 390 changes heading while the compare tab stays open", JSON.stringify({ headingDelta: pinchCompare.headingDelta }));
	evidence.pinSweep.phoneExplore = {
		browse: { bucket: phoneBrowseResult, headingDelta: pinchBrowse.headingDelta },
		detail: { bucket: phoneDetailResult },
		compare: { bucket: phoneCompareResult, info: phoneCompareInfo, headingDelta: pinchCompare.headingDelta },
	};
	check(errs.length === 0, "phone /explore pin sweep raises no page errors", JSON.stringify(errs.slice(0, 3)));
	await ctx.close();
}
{
	// ---------------------------------------------------- phone 390 /
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US", reducedMotion: "reduce", isMobile: true, hasTouch: true });
	await ctx.addInitScript(pinProbeInit);
	const page = await ctx.newPage();
	page.setDefaultTimeout(180000);
	const errs = [];
	page.on("pageerror", (error) => errs.push(String(error)));
	await page.goto(`${base}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await waitOpeningDone(page);
	await settleCamera(page);
	await pauseRaf(page);
	const homePhoneDefault = newSweepBucket("phone:/:default");
	addSweepProbe(homePhoneDefault, "default", await pinProbe(page));
	assertSweep("phone /: default world pins sit on the runtime projection (<=1.5px) with no page overlay", homePhoneDefault, {});
	await page.evaluate(() => document.querySelector('[data-rail-row][data-slug="hygge"] [data-rail-select]')?.click());
	await settleSweep(page);
	const homePhoneSelected = newSweepBucket("phone:/:selected");
	addSweepProbe(homePhoneSelected, "selected:base", await pinProbe(page));
	const pinchHome = await runPinchSweep(page, homePhoneSelected, "selected", "hygge");
	const homePhoneResult = assertSweep("phone /: selected pin and leader rim follow the runtime projection through touch pinch zoom 32–3600 m (<=1.5px)", homePhoneSelected, { range: true });
	check(pinchHome.headingDelta >= 5, "phone /: two-finger twist at 390 changes heading", JSON.stringify({ headingDelta: pinchHome.headingDelta }));
	evidence.pinSweep.phoneHome = {
		default: finishSweepBucket(homePhoneDefault),
		selected: homePhoneResult,
		headingDelta: pinchHome.headingDelta,
	};
	check(errs.length === 0, "phone / pin sweep raises no page errors", JSON.stringify(errs.slice(0, 3)));
	await ctx.close();
}

await browser.close();
const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.label}${r.detail ? ` (${r.detail})` : ""}`);
console.log(`\nBrowse + Compare: ${passed}/${results.length} passed, ${failed} failed`);
if (reportPath) writeFileSync(reportPath, JSON.stringify({ at: new Date().toISOString(), base, total: results.length, passed, failed, results, evidence }, null, 2));
process.exit(failed ? 1 : 0);

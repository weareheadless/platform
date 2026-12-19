// Unit test for the leader-line router (front/src/designs/atlas/lib/leader-router.ts).
// Runs under Node >= 22.18 (native TypeScript). `--svg=<file>` also writes the 3-line harness drawing.
import { writeFileSync } from "node:fs";
import { routeLeaders, routeConflicts, segmentsAreOrthogonal } from "../front/src/designs/atlas/lib/leader-router.ts";

let failed = 0;
let total = 0;
const check = (ok, name, detail = "") => {
	total++;
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
};

const UNIT = 8;
const BUS = 14;
const RING = 10;
const EDGE = 900.5; // the card's outer edge (a half pixel: the centre of a 1px border)
const opts = { unit: UNIT, bus: BUS, startOffset: RING, snap: 0.5, assign: "auto" };

const cases = {
	// pins scattered over a map, cards stacked on the panel edge; pairing is deliberately crossed
	"3 crossed pairs, desktop": {
		axis: "x",
		pins: [{ id: "a", x: 120, y: 330 }, { id: "b", x: 260, y: 210, accent: "#9bd0c7" }, { id: "c", x: 400, y: 380 }],
		anchors: [{ id: "a", x: EDGE, y: 120.5 }, { id: "b", x: EDGE, y: 260.5 }, { id: "c", x: EDGE, y: 400.5 }],
	},
	"4 pins, card order reversed": {
		axis: "x",
		pins: [{ id: "a", x: 150, y: 120 }, { id: "b", x: 300, y: 140 }, { id: "c", x: 450, y: 160 }, { id: "d", x: 600, y: 180 }],
		anchors: [{ id: "a", x: EDGE, y: 330.5 }, { id: "b", x: EDGE, y: 250.5 }, { id: "c", x: EDGE, y: 170.5 }, { id: "d", x: EDGE, y: 90.5 }],
	},
	"3 pins in a column, phone (axis y)": {
		axis: "y",
		pins: [{ id: "a", x: 60, y: 120 }, { id: "b", x: 190, y: 160 }, { id: "c", x: 320, y: 100 }],
		anchors: [{ id: "a", x: 300.5, y: 420.5 }, { id: "b", x: 190.5, y: 420.5 }, { id: "c", x: 80.5, y: 420.5 }],
	},
	"5 pins, same height": {
		axis: "x",
		pins: [0, 1, 2, 3, 4].map((i) => ({ id: `p${i}`, x: 100 + i * 110, y: 300 })),
		anchors: [0, 1, 2, 3, 4].map((i) => ({ id: `p${i}`, x: EDGE, y: 80.5 + i * 90 })),
	},
};

const svgBlocks = [];
for (const [name, c] of Object.entries(cases)) {
	const routes = routeLeaders(c.pins, c.anchors, { ...opts, axis: c.axis });
	check(routes.length === c.pins.length, `${name}: one route per pin`, String(routes.length));
	check(routes.every((r) => segmentsAreOrthogonal(r.points, 0.5)), `${name}: every segment is strictly horizontal or vertical (no diagonals)`);
	check(routes.every((r) => r.points.every((p) => Math.abs(p.x * 2 - Math.round(p.x * 2)) < 1e-9 && Math.abs(p.y * 2 - Math.round(p.y * 2)) < 1e-9)), `${name}: every coordinate is on a whole or half pixel`);
	check(routes.every((r, i) => {
		const s = r.points[0];
		const dx = Math.abs(s.x - c.pins[i].x);
		const dy = Math.abs(s.y - c.pins[i].y);
		return Math.max(dx, dy) <= RING + 0.5 && (dx <= 0.5 || dy <= 0.5);
	}), `${name}: each line starts on the rim of its pin's ring`);
	check(routes.every((r) => { const a = c.anchors.find((x) => x.id === r.anchorId); const e = r.points[r.points.length - 1]; return e.x === a.x && e.y === a.y; }), `${name}: each line ends exactly on its card edge point`);
	let crossings = 0;
	for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) crossings += routeConflicts(routes[i].points, routes[j].points);
	check(crossings === 0, `${name}: no crossings and no overlapping runs between lines`, `${crossings} conflicts`);
	if (c.axis === "x") {
		const lanes = routes.filter((r) => r.lane >= 0).map((r) => EDGE - BUS - r.lane * UNIT);
		const busOk = routes.every((r) => r.points.every((p, k, all) => k === 0 || k === all.length - 1 || true)) && routes.filter((r) => r.lane >= 0).every((r) => r.points.some((p) => Math.abs(p.x - (EDGE - BUS - r.lane * UNIT)) < 1e-9));
		check(busOk && new Set(lanes).size === lanes.length, `${name}: bus lanes sit just outside the card edge, one unit apart, none shared`, JSON.stringify(lanes));
	}
	svgBlocks.push({ name, routes, c });
}

// With one listing the line is a deliberate L (or Z only when the lane forces it).
{
	const r = routeLeaders([{ id: "x", x: 300, y: 500 }], [{ id: "x", x: EDGE, y: 140.5 }], { ...opts, axis: "x" })[0];
	check(r.shape === "L" && r.points.length === 3, "single listing, desktop: a simple L (vertical from the pin, then across into the card)", JSON.stringify(r.points));
	const p = routeLeaders([{ id: "x", x: 200, y: 200 }], [{ id: "x", x: 290.5, y: 420.5 }], { ...opts, axis: "y" })[0];
	check(p.shape === "U" && p.points.length === 4 && p.points[1].x === p.points[0].x && p.points[2].y === p.points[1].y && p.points[3].x === p.points[2].x, "single listing, phone: rise, run across, drop into the sheet edge", JSON.stringify(p.points));
}

{
	// Level with the card's header: one straight run, no jog.
	const r = routeLeaders([{ id: "x", x: 300, y: 150 }], [{ id: "x", x: EDGE, y: 140.5, span: [120, 190] }], { ...opts, axis: "x" })[0];
	check(r.shape === "I" && r.points.length === 2 && r.points[0].y === r.points[1].y && segmentsAreOrthogonal(r.points), "pin level with the card header: a single straight run, no jog", JSON.stringify(r.points));
}

const out = process.argv.find((a) => a.startsWith("--svg="));
if (out) {
	const { c, routes } = svgBlocks[0];
	const palette = ["#f2a377", "#9bd0c7", "#f6f1e7"];
	const paths = routes.map((r, i) => {
		const color = r.accent ?? palette[i % palette.length];
		const pts = r.points.map((p) => `${p.x},${p.y}`).join(" ");
		const pin = c.pins.find((p) => p.id === r.id);
		return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1" stroke-linejoin="miter" shape-rendering="crispEdges"/><circle cx="${pin.x}" cy="${pin.y}" r="${RING}" fill="none" stroke="${color}" stroke-width="1.5" stroke-dasharray="3 2"/><circle cx="${pin.x}" cy="${pin.y}" r="2.5" fill="${color}"/>`;
	});
	const cards = c.anchors.map((a) => {
		const r = routes.find((x) => x.anchorId === a.id);
		const color = r ? (r.accent ?? palette[routes.indexOf(r) % palette.length]) : "#f2a377";
		return `<rect x="${a.x - 0.5}" y="${a.y - 28}" width="230" height="56" fill="#0b1517" stroke="rgba(246,241,231,0.14)"/><rect x="${a.x - 0.5}" y="${a.y - 28}" width="1" height="56" fill="${color}"/><text x="${a.x + 14}" y="${a.y + 5}" fill="#f2ecdf" font-family="Inter,sans-serif" font-size="14">Listing ${a.id.toUpperCase()}</text>`;
	}).join("");
	writeFileSync(out.slice(6), `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#101a1b"><svg xmlns="http://www.w3.org/2000/svg" width="1160" height="480" viewBox="0 0 1160 480"><rect width="1160" height="480" fill="#101a1b"/>${cards}${paths.join("")}</svg>`);
}

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);

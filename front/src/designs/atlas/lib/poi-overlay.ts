/**
 * The selected development, drawn as what it is: a coral ring with its name, a filled dot with
 * an ivory halo and a `Name · 270 m` chip for each nearby place, and a hairline from the
 * development to each of them.
 *
 * The chips are DOM, not map symbols, for three reasons: a chip has a real box a script can
 * measure, its ivory ground makes the label's contrast a property of the design rather than of
 * whatever tile is under it, and the placement pass can keep every chip out of the rail, the
 * panel and the other chips. Placement runs when the camera moves; nothing animates.
 */
import type { NearbyPoi } from "./explorer";
import { glyphMarkup } from "./glyphs";

type Box = { x: number; y: number; w: number; h: number };

type OverlayPayload = {
	locale: "en" | "es";
	nearby: { dev: [number, number]; name: string; pois: NearbyPoi[] } | null;
};

const INITIAL = 6;

const intersects = (a: Box, b: Box, gap = 2) =>
	a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

export function initPoiOverlay(map: any, root: HTMLElement, payload: OverlayPayload, phone: boolean) {
	const config = payload.nearby;
	const layer = root.querySelector<HTMLElement>("[data-poi-layer]");
	const links = root.querySelector<SVGSVGElement>("[data-poi-links]");
	const more = root.querySelector<HTMLButtonElement>("[data-poi-more]");
	if (!config || !config.dev || !layer || !links) return;

	const dev: [number, number] = config.dev;
	let expanded = false;
	let frame = 0;

	const element = (className: string, tag = "div") => {
		const node = document.createElement(tag);
		node.className = className;
		return node;
	};

	const devNode = element("ca-poi-dev");
	devNode.dataset.poiDev = "1";
	const ring = element("ca-poi-dev__ring", "span");
	const devLabel = element("ca-poi-dev__label", "span");
	devLabel.textContent = config.name;
	devNode.append(ring, devLabel);
	layer.append(devNode);

	const nodes = config.pois.map((poi) => {
		const holder = element("ca-poi");
		holder.dataset.poi = "1";
		holder.dataset.poiCategory = poi.category;
		holder.dataset.poiName = poi.name ?? poi.category;
		holder.dataset.poiDistance = poi.distance;
		const dot = element("ca-poi__dot", "span");
		const chip = element("ca-poi__chip", "span");
		const glyph = element("ca-poi__glyph", "span");
		glyph.innerHTML = glyphMarkup(poi.category);
		const label = element("ca-poi__label", "span");
		if (poi.name) {
			const name = element("ca-poi__name", "span");
			name.textContent = poi.name;
			const sep = element("ca-poi__sep", "span");
			sep.textContent = "·";
			const distance = element("ca-poi__dist", "span");
			distance.textContent = poi.distance;
			label.append(name, sep, distance);
		} else {
			label.textContent = poi.distance;
		}
		chip.title = poi.label;
		chip.append(glyph, label);
		holder.append(dot, chip);
		layer.append(holder);
		return { poi, holder, chip };
	});

	const lines = nodes.map(() => {
		const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
		line.setAttribute("class", "ca-poi-link");
		links.append(line);
		return line;
	});

	const visible = () => (expanded ? nodes : nodes.slice(0, INITIAL));

	const layout = () => {
		frame = 0;
		if (!map?.project || !root.clientWidth) return;
		const rootBox = root.getBoundingClientRect();
		const W = root.clientWidth;
		const H = root.clientHeight;
		const reserved: Box[] = [];
		for (const selector of [".ca-explore", ".ca-instrument", ".ca-head", "[data-map-info]", "[data-poi-more]", ".ca-map__hud--tl", ".ca-map__hud--bl", ".ca-map__hud--br", ".ca-map__hud--home"]) {
			const target = document.querySelector<HTMLElement>(selector);
			if (!target || target.hidden || target.offsetParent === null) continue;
			const box = target.getBoundingClientRect();
			if (!box.width || !box.height) continue;
			const rect = { x: box.left - rootBox.left, y: box.top - rootBox.top, w: box.width, h: box.height };
			if (rect.x + rect.w <= 0 || rect.y + rect.h <= 0 || rect.x >= W || rect.y >= H) continue;
			reserved.push(rect);
		}

		const onScreen = (point: { x: number; y: number }) => point.x > -16 && point.y > -16 && point.x < W + 16 && point.y < H + 16;
		const devPoint = map.project(dev);
		const shown = visible();
		const points = shown.map((entry) => map.project([entry.poi.lng, entry.poi.lat]));

		// Every dot is placed first, so a chip never covers another place's dot.
		const dots = points.filter(onScreen).map((point) => ({ x: point.x - 6, y: point.y - 6, w: 12, h: 12 }));
		const placed: Box[] = [];

		const measure = (chip: HTMLElement) => {
			chip.hidden = false;
			chip.style.visibility = "hidden";
			const size = { w: chip.offsetWidth, h: chip.offsetHeight };
			chip.style.visibility = "";
			chip.hidden = true;
			return size;
		};

		const place = (point: { x: number; y: number }, chip: HTMLElement, size: { w: number; h: number }, ownDot: Box | null) => {
			const offsets: [number, number][] = [];
			const nudge = size.h / 2 + 8;
			for (const r of [9, 18, 28, 40, 56]) {
				const d = r * 0.74;
				offsets.push(
					[r, -size.h / 2],
					[-r - size.w, -size.h / 2],
					[r, -size.h / 2 - nudge],
					[-r - size.w, -size.h / 2 + nudge],
					[-size.w / 2, -r - size.h],
					[-size.w / 2, r],
					[d, -d - size.h],
					[-size.w - d, -d - size.h],
					[d, d],
					[-size.w - d, d],
				);
			}
			for (const [dx, dy] of offsets) {
				const box: Box = { x: point.x + dx, y: point.y + dy, w: size.w, h: size.h };
				if (box.x < 6 || box.y < 6 || box.x + box.w > W - 6 || box.y + box.h > H - 6) continue;
				if (reserved.some((other) => intersects(box, other))) continue;
				if (placed.some((other) => intersects(box, other))) continue;
				if (dots.some((dot) => dot !== ownDot && intersects(box, dot, 1))) continue;
				chip.style.left = `${Math.round(dx)}px`;
				chip.style.top = `${Math.round(dy)}px`;
				chip.hidden = false;
				chip.dataset.placed = "1";
				placed.push(box);
				return true;
			}
			chip.hidden = true;
			chip.dataset.placed = "0";
			return false;
		};

		// The development first: its ring and its name anchor the whole picture.
		devNode.hidden = !onScreen(devPoint);
		devNode.style.transform = `translate3d(${Math.round(devPoint.x)}px, ${Math.round(devPoint.y)}px, 0)`;
		if (!devNode.hidden) {
			devLabel.hidden = false;
			const size = measure(devLabel);
			let ok = false;
			for (const [dx, dy] of [
				[-size.w / 2, -28 - size.h],
				[16, -size.h / 2],
				[-size.w - 16, -size.h / 2],
				[-size.w / 2, 18],
			]) {
				const box: Box = { x: devPoint.x + dx, y: devPoint.y + dy, w: size.w, h: size.h };
				if (box.x < 6 || box.y < 6 || box.x + box.w > W - 6 || box.y + box.h > H - 6) continue;
				if (reserved.some((other) => intersects(box, other))) continue;
				devLabel.style.left = `${Math.round(dx)}px`;
				devLabel.style.top = `${Math.round(dy)}px`;
				placed.push(box);
				ok = true;
				break;
			}
			devLabel.hidden = !ok;
			reserved.push({ x: devPoint.x - 9, y: devPoint.y - 9, w: 18, h: 18 });
		}

		// Position and measure every shown place first, then place the widest chip first: a long
		// name takes the open lane before the short ones fill it.
		type Row = { index: number; entry: (typeof nodes)[number]; point: { x: number; y: number }; size: { w: number; h: number } };
		const rows = nodes.map((entry, index): Row | null => {
			const shownIndex = shown.indexOf(entry);
			const point = shownIndex >= 0 ? points[shownIndex] : null;
			const visibleNow = Boolean(point && onScreen(point!));
			entry.holder.hidden = !visibleNow;
			if (!visibleNow) {
				lines[index]!.setAttribute("visibility", "hidden");
				entry.chip.dataset.placed = "0";
				return null;
			}
			entry.holder.style.transform = `translate3d(${Math.round(point!.x)}px, ${Math.round(point!.y)}px, 0)`;
			return { index, entry, point: point!, size: measure(entry.chip) };
		}).filter((row): row is Row => row !== null);

		for (const row of [...rows].sort((a, b) => b.size.w - a.size.w)) {
			const ownDot = dots.find((dot) => Math.abs(dot.x + 6 - row.point.x) < 0.5 && Math.abs(dot.y + 6 - row.point.y) < 0.5) ?? null;
			place(row.point, row.entry.chip, row.size, ownDot);
		}

		for (const row of rows) {
			const line = lines[row.index]!;
			if (devNode.hidden) {
				line.setAttribute("visibility", "hidden");
			} else {
				line.setAttribute("visibility", "visible");
				line.setAttribute("x1", String(Math.round(devPoint.x)));
				line.setAttribute("y1", String(Math.round(devPoint.y)));
				line.setAttribute("x2", String(Math.round(row.point.x)));
				line.setAttribute("y2", String(Math.round(row.point.y)));
			}
		}

		if (more) {
			const total = nodes.length;
			more.hidden = total <= INITIAL;
			more.textContent = expanded ? (more.dataset.labelRest ?? "") : (more.dataset.labelTotal ?? "");
			more.setAttribute("aria-pressed", String(expanded));
			more.setAttribute("aria-label", `${expanded ? (more.dataset.labelLess ?? "") : (more.dataset.labelMore ?? "")} (${total})`);
		}
		links.setAttribute("viewBox", `0 0 ${W} ${H}`);
		(window as any).__atlasPois = {
			total: nodes.length,
			shown: shown.length,
			expanded,
			placed: nodes.filter((entry) => entry.chip.dataset.placed === "1").length,
		};
	};

	const schedule = () => {
		if (frame) return;
		frame = requestAnimationFrame(layout);
	};

	const fit = () => {
		const shown = visible().map((entry) => [entry.poi.lng, entry.poi.lat] as [number, number]);
		if (!shown.length) return;
		const all = [dev, ...shown];
		const west = Math.min(...all.map((point) => point[0]));
		const east = Math.max(...all.map((point) => point[0]));
		const south = Math.min(...all.map((point) => point[1]));
		const north = Math.max(...all.map((point) => point[1]));
		const wide = root.clientWidth >= 1100;
		map.fitBounds([[west, south], [east, north]], {
			padding: phone ? { top: 96, right: 22, bottom: 44, left: 22 } : wide ? { top: 112, right: 270, bottom: 80, left: 500 } : { top: 96, right: 56, bottom: 64, left: 56 },
			maxZoom: 15.4,
			duration: 0,
		});
		schedule();
	};

	more?.addEventListener("click", () => {
		expanded = !expanded;
		fit();
		schedule();
	});

	map.on("move", schedule);
	map.on("resize", schedule);

	fit();
	requestAnimationFrame(() => requestAnimationFrame(layout));
	window.setTimeout(layout, 350);
}

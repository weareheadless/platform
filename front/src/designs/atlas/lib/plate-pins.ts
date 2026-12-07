/**
 * A plate's pins, laid out in the page: no map, no tiles, no camera.
 *
 * The server already put every pin at its projected percentage; this only moves each chip so
 * its label clears the other chips, the other dots, the development's own label and the
 * plate's controls, drawing a hairline from a chip back to its dot when it sits away from it.
 * With no script the dots and chips are still on the page at their true positions.
 */

type Box = { x: number; y: number; w: number; h: number };

const intersects = (a: Box, b: Box, gap = 2) =>
	a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

function overlay(plate: HTMLElement) {
	const layer = plate.querySelector<HTMLElement>("[data-plate-pins]");
	if (!layer) return;
	const more = plate.querySelector<HTMLButtonElement>("[data-pin-more]");
	// Only pins that carry a label chip take part in the layout; a bare dot stays put.
	const pins = [...layer.querySelectorAll<HTMLElement>("[data-pin].ca-pin--labelled")];
	const marker = layer.querySelector<HTMLElement>("[data-pin-marker]");
	if (!pins.length) return;

	// The leaders are painted, not laid out: a canvas line has no box, so drawing one can
	// never register as a layout shift.
	const canvas = document.createElement("canvas");
	canvas.className = "ca-plate__leaders";
	canvas.setAttribute("aria-hidden", "true");
	layer.prepend(canvas);
	const context = canvas.getContext("2d");

	const shownCount = Number(more?.dataset.pinShown ?? pins.length) || pins.length;
	let expanded = false;
	let frame = 0;

	const layout = () => {
		frame = 0;
		const box = layer.getBoundingClientRect();
		if (!box.width || !box.height) return;
		const W = box.width;
		const H = box.height;
		const point = (element: HTMLElement) => ({
			x: (Number(element.dataset.pinX) / 100) * W,
			y: (Number(element.dataset.pinY) / 100) * H,
		});

		const visible = expanded ? pins : pins.slice(0, shownCount);
		const reserved: Box[] = [];
		if (more && !more.hidden) {
			const r = more.getBoundingClientRect();
			if (r.width) reserved.push({ x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height });
		}
		if (marker && !marker.classList.contains("is-off")) {
			const label = marker.querySelector<HTMLElement>(".ca-pin-marker__label");
			const r = (label ?? marker).getBoundingClientRect();
			if (r.width) reserved.push({ x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height });
			const m = point(marker);
			reserved.push({ x: m.x - 10, y: m.y - 10, w: 20, h: 20 });
		}

		const dots = visible.map((pin) => {
			const p = point(pin);
			return { x: p.x - 5, y: p.y - 5, w: 10, h: 10 };
		});
		const placed: Box[] = [];
		// Measured and hidden with opacity, never with `hidden`: an element that appears in the
		// viewport registers as a layout shift, and these chips are overlays, not content.
		const measure = (chip: HTMLElement) => {
			chip.style.opacity = "0";
			const size = { w: chip.offsetWidth, h: chip.offsetHeight };
			chip.style.opacity = "";
			return size;
		};

		const place = (p: { x: number; y: number }, chip: HTMLElement, size: { w: number; h: number }, ownDot: Box) => {
			const offsets: [number, number][] = [];
			const nudge = size.h / 2 + 8;
			for (const r of [9, 18, 28, 40, 56, 74]) {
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
				const candidate: Box = { x: p.x + dx, y: p.y + dy, w: size.w, h: size.h };
				if (candidate.x < 4 || candidate.y < 4 || candidate.x + candidate.w > W - 4 || candidate.y + candidate.h > H - 4) continue;
				if (reserved.some((other) => intersects(candidate, other))) continue;
				if (placed.some((other) => intersects(candidate, other))) continue;
				if (dots.some((dot) => dot !== ownDot && intersects(candidate, dot, 1))) continue;
				// Transform, not left/top: a moved chip is not a layout shift.
				chip.style.transform = `translate(${Math.round(dx) - 8}px, ${Math.round(dy) + 10}px)`;
				chip.dataset.offset = String(Math.round(Math.hypot(dx, dy)));
				chip.classList.remove("is-unplaced");
				placed.push(candidate);
				return candidate;
			}
			chip.classList.add("is-unplaced");
			return null;
		};

		pins.forEach((pin) => { pin.classList.toggle("is-off", !visible.includes(pin)); });

		const rows = visible.map((pin) => ({ pin, p: point(pin), size: measure(pin.querySelector<HTMLElement>(".ca-pin__chip")!) }))
			.sort((a, b) => b.size.w - a.size.w);

		for (const row of rows) {
			const chip = row.pin.querySelector<HTMLElement>(".ca-pin__chip")!;
			const ownDot = dots[visible.indexOf(row.pin)]!;
			place(row.p, chip, row.size, ownDot);
		}

		// A chip that sits away from its dot gets a hairline back to it.
		if (context) {
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			canvas.width = Math.round(W * dpr);
			canvas.height = Math.round(H * dpr);
			canvas.style.width = `${W}px`;
			canvas.style.height = `${H}px`;
			context.setTransform(dpr, 0, 0, dpr, 0, 0);
			context.clearRect(0, 0, W, H);
			context.strokeStyle = "rgba(217, 119, 87, 0.55)";
			context.lineWidth = 1;
			for (const pin of pins) {
				const chip = pin.querySelector<HTMLElement>(".ca-pin__chip");
				if (pin.classList.contains("is-off") || !chip || chip.classList.contains("is-unplaced")) continue;
				const p = point(pin);
				if (Number(chip.dataset.offset ?? 0) < 16) continue;
				const r = chip.getBoundingClientRect();
				const cx = Math.min(Math.max(p.x, r.left - box.left), r.right - box.left);
				const cy = Math.min(Math.max(p.y, r.top - box.top), r.bottom - box.top);
				context.beginPath();
				context.moveTo(Math.round(p.x) + 0.5, Math.round(p.y) + 0.5);
				context.lineTo(Math.round(cx) + 0.5, Math.round(cy) + 0.5);
				context.stroke();
			}
		}

		if (more) {
			more.hidden = pins.length <= shownCount;
			more.textContent = expanded ? (more.dataset.labelRest ?? "") : (more.dataset.labelTotal ?? "");
			more.setAttribute("aria-pressed", String(expanded));
			more.setAttribute("aria-label", `${expanded ? (more.dataset.labelLess ?? "") : (more.dataset.labelMore ?? "")} (${pins.length})`);
		}
		(window as any).__platePins = { total: pins.length, shown: visible.length, expanded, placed: pins.filter((pin) => !pin.classList.contains("is-off") && !pin.querySelector<HTMLElement>(".ca-pin__chip")!.classList.contains("is-unplaced")).length };
	};

	const schedule = () => {
		if (frame) return;
		frame = requestAnimationFrame(layout);
	};

	more?.addEventListener("click", () => {
		expanded = !expanded;
		schedule();
	});
	window.addEventListener("resize", schedule);
	layout();
	requestAnimationFrame(() => requestAnimationFrame(layout));
}

export function initPlatePins() {
	for (const plate of document.querySelectorAll<HTMLElement>("[data-plate]")) overlay(plate);
}

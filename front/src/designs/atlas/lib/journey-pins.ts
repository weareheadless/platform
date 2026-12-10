/**
 * The journey's pins: the coral marker that rises out of the ground at the home the camera is
 * passing.
 *
 * They are DOM, not map layers, and that is the whole reason the journey can be smooth. A
 * circle or symbol layer can only animate by being repainted, which makes the map render a
 * frame for every step of the rise; a DOM pin is a composited layer, so its rise costs a
 * transform and an opacity on the GPU and the map does not render at all. The pin is anchored
 * by `map.project()`, so the same element follows the camera, is correct under a tilt, and is
 * hidden by nothing: the reading surface is reserved out of the map's padding, not painted over
 * it.
 *
 * At most three exist at a time — the home being passed, the one coming and the one just left —
 * because the journey's lead is under one home. Everything else in the area keeps its quiet dot.
 */
import { journeyPinScale, journeyPinShadow } from "./journey";

export type PinView = {
	slug: string;
	lng: number;
	lat: number;
	/** 0 at the ground, 1 fully risen. */
	rise: number;
	active: boolean;
	name: string;
	price: string;
};

type PinNode = {
	root: HTMLElement;
	marker: HTMLElement;
	shadow: HTMLElement;
	label: HTMLElement;
	name: HTMLElement;
	price: HTMLElement;
	slug: string;
	labelShown: boolean;
};

export type Projector = (lng: number, lat: number) => { x: number; y: number };

export function createJourneyPins(layer: HTMLElement | null) {
	const nodes = new Map<string, PinNode>();
	let shown = 0;

	const build = (view: PinView): PinNode => {
		const root = document.createElement("div");
		root.className = "cw__pin";
		root.dataset.pin = view.slug;
		const shadow = document.createElement("span");
		shadow.className = "cw__pin__shadow";
		const marker = document.createElement("span");
		marker.className = "cw__pin__marker";
		const body = document.createElement("span");
		body.className = "cw__pin__body";
		const dot = document.createElement("span");
		dot.className = "cw__pin__dot";
		body.append(dot);
		marker.append(body);
		const label = document.createElement("span");
		label.className = "cw__pin__label";
		const name = document.createElement("span");
		name.className = "cw__pin__name";
		const price = document.createElement("span");
		price.className = "cw__pin__price cw__num";
		label.append(name, price);
		root.append(shadow, marker, label);
		layer?.append(root);
		const node: PinNode = { root, marker, shadow, label, name, price, slug: view.slug, labelShown: false };
		nodes.set(view.slug, node);
		return node;
	};

	return {
		/** The same pose the map was just given, so the pins and the ground cannot disagree. */
		render(views: PinView[], project: Projector, frame: { width: number; height: number }) {
			const keep = new Set<string>();
			shown = 0;
			for (const view of views.slice(0, 3)) {
				const node = nodes.get(view.slug) ?? build(view);
				keep.add(view.slug);
				const point = project(view.lng, view.lat);
				const inside = point.x > -80 && point.y > -80 && point.x < frame.width + 80 && point.y < frame.height + 120;
				node.root.hidden = !inside;
				if (!inside) continue;
				shown += 1;
				const scale = journeyPinScale(view.rise);
				node.root.style.transform = `translate3d(${Math.round(point.x)}px, ${Math.round(point.y)}px, 0)`;
				node.root.classList.toggle("cw__pin--active", view.active);
				node.marker.style.transform = `translate(-50%, -100%) scale(${scale.toFixed(3)})`;
				node.marker.style.opacity = String(view.rise <= 0.02 ? 0 : Math.min(1, 0.25 + view.rise * 0.9).toFixed(3));
				const shadow = journeyPinShadow(view.rise);
				node.shadow.style.transform = `translate(-50%, -50%) scale(${(0.45 + view.rise * 0.85).toFixed(3)}, ${(0.45 + view.rise * 0.5).toFixed(3)})`;
				node.shadow.style.opacity = shadow.toFixed(3);
				// A pin states its home as soon as it is readable — the record names the same
				// home at that moment, so a stop between two homes is never unattributed.
				const labelOn = view.active && view.rise > 0.3;
				if (labelOn !== node.labelShown) {
					node.labelShown = labelOn;
					node.label.classList.toggle("is-shown", labelOn);
					if (labelOn) {
						node.name.textContent = view.name;
						node.price.textContent = view.price;
					}
				}
			}
			for (const [slug, node] of nodes) {
				if (keep.has(slug)) continue;
				node.root.remove();
				nodes.delete(slug);
			}
			return shown;
		},
		/** Re-anchor without a new pose: a manual pan moves the ground under a resting pin. */
		clear() {
			for (const node of nodes.values()) node.root.remove();
			nodes.clear();
			shown = 0;
		},
		count: () => shown,
	};
}

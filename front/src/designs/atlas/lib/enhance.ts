/**
 * The enhancement switch: three levers, one name.
 *
 * The owner's brief is "enhance, not blur" — the map should read as more modern and more
 * expensive without anything being softened. Tilt-shift was rejected outright, so nothing here
 * blurs, blurs-looking, or fake-sharpens the frame. Three levers were accepted as a prototype:
 *
 *   ss     true supersampling: the framebuffer is rendered above CSS size and presented at CSS
 *          size, so tile edges, glyphs and building silhouettes are antialiased by the
 *          compositor's own box filter instead of by an unsharp mask.
 *   bloom  highlight-safe bloom: only the brightest light on the map glows, added with a screen
 *          blend, which cannot exceed white (see bloom-layer.mjs).
 *   grain  a static 3-5% micro grain, so a still reads as photographed rather than rendered.
 *
 * They are one switch because they were priced as one look, and they are separately selectable
 * because a look that cannot be measured one lever at a time cannot be argued about:
 *
 *   ?enhance=all          every lever, including the one the verdict drops
 *   ?enhance=none         today's shipped frame, byte for byte
 *   ?enhance=ss           one lever
 *   ?enhance=ss,grain     a subset
 *
 * `window.__atlasEnhance` (installed by map-client) sets the same levers at runtime for a
 * capture harness, so two frames can be shot from one page and one camera.
 */

export type Lever = "ss" | "bloom" | "grain";
export const LEVERS: Lever[] = ["ss", "bloom", "grain"];

export type Enhance = Record<Lever, boolean>;

/**
 * The branch's default: the two levers that survive measurement, not all three.
 *
 * Bloom is built and selectable (`?enhance=bloom`, `?enhance=all`) but is not on by default: on
 * this style's own light there is no highlight headroom to isolate, so it is either invisible or
 * a veil. The measurement is in `docs/evidence/atlas-enhance/`. `?enhance=none` is the baseline
 * every capture pair is measured against.
 */
export const ENHANCE_DEFAULT = "ss,grain";

/**
 * Read the switch. Unknown tokens are ignored rather than fatal: a page must never break
 * because a URL carries a lever this build does not have.
 */
export function parseEnhance(search: string): Enhance {
	const raw = new URLSearchParams(search).get("enhance");
	const tokens = (raw ?? ENHANCE_DEFAULT)
		.toLowerCase()
		.split(",")
		.map((token) => token.trim())
		.filter(Boolean);
	const on = { ss: false, bloom: false, grain: false };
	for (const token of tokens) {
		if (token === "all") for (const lever of LEVERS) on[lever] = true;
		else if (token === "none" || token === "off") for (const lever of LEVERS) on[lever] = false;
		else if (token === "ss" || token === "bloom" || token === "grain") on[token] = true;
	}
	return on;
}

/**
 * Supersampling is measured, not doubled.
 *
 * Fill rate is the whole cost of this lever: every extra device pixel is a fragment the
 * terrain, the extrusions and the roof mesh all pay for again. So the pick is the largest ratio
 * on a short ladder that fits a *device-pixel budget*, computed from the real canvas box:
 *
 *   - desktop 6.0 Mpx: 1440x900 at 2x is 5.18 Mpx, so a laptop screen gets the cap.
 *   - phone / touch 2.0 Mpx: 390x844 at 2x is 1.32 Mpx, so a phone also gets 2x, but a
 *     1200x2000 tablet canvas does not (4.8 Mpx at 2x) and steps down the ladder instead.
 *   - the cap is 2x. Above it a 1x screen pays four fragments for a 2x image and the map is
 *     already being upscaled by the compositor; there is nothing left to antialias.
 *   - never below what the build renders today (devicePixelRatio on desktop, its 1.5 cap on a
 *     phone), so turning the lever on can improve a frame but can never degrade one.
 */
export const SS_CAP = 2;
const LADDER = [1, 1.25, 1.5, 1.75, 2];
const BUDGET_DESKTOP = 6_000_000;
const BUDGET_TOUCH = 2_000_000;

export type RatioPick = {
	ratio: number;
	/** What the build would render at with the lever off. */
	baseline: number;
	source: "baseline" | "budget" | "cap";
	reason: string;
	budget: number;
	devicePixels: number;
};

export function choosePixelRatio(input: { cssWidth: number; cssHeight: number; dpr: number; phone: boolean }): RatioPick {
	const { cssWidth, cssHeight, dpr, phone } = input;
	const area = Math.max(1, cssWidth * cssHeight);
	const baseline = Math.max(1, phone ? Math.min(dpr, 1.5) : dpr);
	const budget = phone ? BUDGET_TOUCH : BUDGET_DESKTOP;
	const fits = Math.sqrt(budget / area);
	const capped = Math.min(SS_CAP, fits);
	let ratio = LADDER[0];
	for (const step of LADDER) if (step <= capped + 1e-9) ratio = step;
	const source = ratio >= SS_CAP ? "cap" : "budget";
	const picked = Math.max(baseline, ratio);
	return {
		ratio: picked,
		baseline,
		source: picked === baseline ? "baseline" : source,
		reason:
			picked === baseline
				? `budget allows ${ratio.toFixed(2)}x, already rendering at ${baseline.toFixed(2)}x`
				: `${(area / 1e6).toFixed(2)} Mpx CSS, budget ${(budget / 1e6).toFixed(1)} Mpx -> ${ratio.toFixed(2)}x (${((area * picked * picked) / 1e6).toFixed(2)} Mpx device)`,
		budget,
		devicePixels: Math.round(area * picked * picked),
	};
}

/**
 * Bloom, as a gate on the frame's own light.
 *
 * The gate opens above `threshold` in the 0..1 sRGB the framebuffer holds and reaches full at
 * `threshold + knee`. On this map the measured values are: a lit white roof top ~0.81, sunlit
 * sand ~0.88, the surf line ~0.90. So the threshold sits above the roof field's own body and
 * inside the top of its white, which is what keeps the town from becoming one lit surface.
 * `strength` is the screen blend's amplitude; screen cannot pass white, so no setting of it can
 * clip a pixel that was not already clipped.
 */
export const BLOOM = {
	threshold: 0.72,
	knee: 0.14,
	strength: 0.1,
	/** The glow is sampled at 1/4 linear resolution: the upsample *is* the blur, and it is free. */
	downscale: 4,
};

/**
 * Grain, as the strength it is *measured* at rather than a number that sounds right.
 *
 * `opacity` is the layer's own opacity, and the grain's strength on the frame is not that
 * number: the noise tile is blended with `overlay`, which is the identity at mid-grey, so it
 * adds variance and leaves the mean where it was. Measured on a flat field
 * (`docs/evidence/atlas-enhance/`, grain calibration): the tile's own modulation is 5.9% at
 * opacity 1, so 0.7 is 4.1% with the mean within a level of where it was. The tile is generated
 * in sRGB, not the SVG filter default's linearRGB — in linear space a 0.5 mean paints as 0.73
 * and the layer lightens the whole frame instead of texturing it.
 */
export const GRAIN = { opacity: 0.7 };

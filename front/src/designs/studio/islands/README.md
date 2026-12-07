# Studio islands

Vanilla TypeScript ports of the interactive pieces of the old `weareheadless.com`
studio pages. The design pack renders every piece as complete, static markup; the
islands only enhance it. Nothing here is required for the page's content, and
nothing here runs before first paint.

## Mounting

`motion.ts` must call the single entry point after paint — this is the one wire
the pack still owes:

```ts
import { mountStudioIslands } from "./islands";

export default async function studio() {
	// …the design's own GSAP/ScrollTrigger effects…
	await mountStudioIslands();
}
```

`mountStudioIslands()` finds each island by `data-studio-island`, checks its
conditions, and **dynamic-imports only the island it needs**. A phone, a
reduced-motion visitor, or a page without the reel never downloads the egg, the
reel, the lab or anything else. Each island is imported once per element.

| `data-studio-island` | Where | When it is imported |
| --- | --- | --- |
| `egg` | the `.egg-stage` div in `.studio-nav` | fine pointer, ≥900px, not reduced-motion, >2 cores |
| `reel` | the `.reel` wrapper | element exists with a slide payload |
| `live` | the live `<section>` | element exists with a `data-studio-live` payload |
| `queue` | the `.queue-card` | element exists |
| `lab` | the `.lab` | element exists |

---

## `egg`

`data-studio-island="egg"` goes on the empty `.egg-stage` div inside the
`.studio-nav` pill. The island appends its `<svg>` there and overlays the brand
image with two alpha layers. The stage's own position/size comes from the
design's `.egg-stage` CSS (the island sets it inline only when it has to create
the host itself).

A `<script type="application/json" data-studio-egg>` beside it names the pieces:

```json
{
	"mark": "/brand-mark.png",
	"frame": "/brand-mark-frame.png",
	"figure": "/brand-mark-figure.png",
	"markSelector": "[data-studio-brand-mark] img"
}
```

`frame` and `figure` are the two cut layers of the mark (the box, and the painted
walker that fades out when he comes alive). The island hides the visible
`<img>` while he animates and puts it back on teardown.

The tolerant fallback: `data-studio-island="egg"` on the pill itself, the mark as
`.brand img`, and `data-studio-egg-frame` / `data-studio-egg-figure` on the pill.

---

## `reel`

`data-studio-island="reel"` goes on the `.reel` wrapper. The block renders the
static fallback (slide 1 as an eager, high-priority `<img>`, the chrome, the
caption, the ticks, the pause button and the screen-reader list) and a JSON
payload with the full slide list.

```json
{
	"slides": [
		{
			"key": "susi",
			"name": "Susi MacDonald",
			"note": "Riviera Maya real estate",
			"domain": "susimacdonald.com",
			"url": "https://susimacdonald.com",
			"poster": "/reel/susi-1440.webp",
			"posterSmall": "/reel/susi-720.webp",
			"film": "/reel/susi-scroll-1280.mp4",
			"metric": "health 92% · speed 88%"
		}
	],
	"copy": { "label": "Recent work", "live": "Live", "browse": "…", "next": "Show", "pause": "Pause", "play": "Play" }
}
```

`metric` is optional; the caption falls back to `domain`. `poster`/`posterSmall`
(and the older `poster1440`/`poster720`) are accepted. The JSON rides in
`<script type="application/json" data-studio-reel>`.

The island reads the rest from the markup's own classes (the original's
selectors, ported): `.reel-stage`, `.reel-canvas`, `.reel-url b`,
`.reel-caption-index` (its leading number is rewritten without touching the
`<em>/NN</em>`), `.reel-caption-name` (+ its `<small>`), `.reel-caption-metric`,
`.reel-rail` (its inner `<b>` is the bar), `.reel-ticks button`, `.reel-pause`.
The pack styles `.reel-hint` but does not render it; the island creates it, as
the original did, and shows it only when the window can be scrubbed.

The tolerant fallback: `data-reel-stage`, `data-reel-canvas`, `data-reel-url`,
`data-reel-index`, `data-reel-name`/`data-reel-name-text`, `data-reel-note`,
`data-reel-metric`, `data-reel-rail`, `data-reel-hint`, `data-reel-tick`,
`data-reel-pause`, and a `data-studio-reel-data` JSON with `words` instead of
`copy`.

---

## `live`

`data-studio-island="live"` goes on the section. The pack server-renders the
intro, the totals shell and an empty grid; the island fetches the endpoint,
validates the payload the way the original did, and builds the cards.

```json
{
	"endpoint": "https://api.helloada.app/v1/public/portfolio",
	"note": "…",
	"labels": { "sites": "…", "health": "…", "speed": "…", "growth": "…", "fixes": "…", "fixesNote": "…", "growthWindow": "…", "sinceLaunch": "…", "updated": "…", "daily": "…", "live": "…", "newSite": "…", "firstWindow": "…", "noGrowth": "…", "seePlans": "…", "percentOnly": "…" },
	"packages": { "growth": "Growth", "website": "Website only" }
}
```

`endpoint` is the full portfolio URL (the island does not append a path to it if
it already ends in `/public/portfolio`). The island writes the four
`.live-totals > div > b` values and fills `.live-grid`. With no portfolio it
leaves the section as the header only — the honest empty state — and logs
`portfolio_unavailable`. The fallback `data-studio-live-src` on the section is
also read.

---

## `queue`

`data-studio-island="queue"` goes on the `.queue-card`, which is server-rendered
in its open state. The island builds the resolved block from the copy beside it
(the original rendered one branch or the other):

```json
{ "approve": "…", "decline": "…", "approved": "…", "declined": "…", "approvedNote": "…", "declinedNote": "…", "pipeline": ["…", "…", "…"], "replay": "…" }
```

The buttons are `.queue-approve` / `.queue-decline`; the pipeline is
`.queue-steps span` (step 2 goes `is-done`, step 3 goes `is-live` only when
approved). The result the island builds is `.queue-result` with a
`.queue-stamp.is-approved|is-declined`, a note and a `.queue-replay` button. If a
pack renders both branches itself, the island toggles its pre-rendered
`[data-queue-result]` instead.

---

## `lab`

`data-studio-island="lab"` goes on the `.lab`. The pack server-renders the worked
example's output and the controls; the island reads the controls back out of the
DOM and recomputes with the same pure `score()`.

```json
{ "input": { "…": "the worked example, as a ScoreInput…" }, "copy": { "score": "…", "capped": "…", "cappedNote": "…" } }
```

The controls are the five `.lab-slider input[type=range]` in order
(demand, position, target, win chance, freshness) and the four `.lab-choice`
groups in order (intent, value, relevance, completeness), each a row of buttons
whose `aria-pressed="true"` one is current. The readout is `.lab-score` (with
`is-capped`), `.lab-score > b`, `.lab-tower .lab-bar` in order
(clicks/money/log/factor), `.lab-math dd` in order, and `.lab-announce`. The
island adds and removes the capped `<em>` and `.lab-capped` note. `data-lab-*`
attributes are honoured when present.

The scoring constants and worked example live in `engine-model.ts` (the source's
own file). The pack's `constants.ts` is the same copy, so the lab and the printed
example cannot disagree; keep them in step.

---

## Files

| File | What it is |
| --- | --- |
| `index.ts` | `mountStudioIslands()`; the lazy loader |
| `egg-sim.ts` | the stickman's simulation, copied unchanged from the source |
| `egg.ts` | the egg's vanilla driver |
| `reel.ts` | the reel's vanilla port |
| `live.ts` | the live section's vanilla port |
| `queue.ts` | the queue's vanilla port |
| `lab.ts` | the scoring lab's vanilla port |
| `engine-model.ts` | the scoring model, copied unchanged from the source |

# AI map review harness

Self-contained local comparison sheet for the offline art study in
[`docs/art-direction/AI_MAP_EXPERIMENT.md`](../../../art-direction/AI_MAP_EXPERIMENT.md)
(steps 1 and 3): control vs. candidates A/B/C at identical scale, bare, under a
schematic dashboard veil, with a shared landmark overlay.

Plain HTML/CSS/JS. No build step, no bundler, no network requests, no external
fonts or libraries.

## Files

Everything lives in `docs/evidence/ai-map/review/`:

| File | Role |
| --- | --- |
| `review.html` | Entry point. Open this. |
| `review.js` | All behaviour (plain JS). |
| `review.css` | Utilitarian styling, sharp corners. |
| `review-config.json` | Image paths, fallbacks, frame size, crop presets. |
| `landmarks.json` | Landmark points (`{imageWidth, imageHeight, points:[]}`). |
| `README.md` | This file. |

Images are expected beside the review folder in `docs/evidence/ai-map/`
(paths are relative to `review.html`):

| Slot | Expected file | Fallback |
| --- | --- | --- |
| Control | `../control/.work/01-app.png` | `../control/01-app.png` |
| Candidate A | `../candidate-A-enhanced.png` | — |
| Candidate B | `../candidate-B-illustration.png` | — |
| Candidate C | `../candidate-C-cinematic.png` | — |

All four are same-size 1440x833 frames. If a file is absent the harness keeps
the frame geometry and shows a striped **Missing image** panel naming the slot
and the exact path(s) it tried. Fallbacks are tried in order. Missing images
are not fatal: you can still review the files that are present and add
landmarks.

## Opening

Double-click `review.html` (or open `file:///…/docs/evidence/ai-map/review/review.html`)
in a browser. It works immediately from `file://`.

Browsers block `fetch()` of local JSON on `file://` URLs. So:

- **Served over http(s)**: serve from `docs/evidence/ai-map` (not the `review`
  folder, so `../control` and the candidate PNGs resolve), then open
  `http://127.0.0.1:8000/review/review.html`:
  `python3 -m http.server 8000 --directory docs/evidence/ai-map`.
  `review-config.json` and `landmarks.json` are read live on every reload, and
  edits to either file take effect on refresh.
- **Opened via `file://`**: the harness falls back to built-in defaults that
  mirror `review-config.json`, and to the last browser autosave for landmarks
  (or an empty list). Use **Load config…** / **Load landmarks…** to pick an
  edited file from disk; the choice applies for the current tab. The status
  line always names the active config and landmarks source.

The control path fallback (`control/.work/01-app.png` → `control/01-app.png`)
is what lets the harness open before or after the capture worker finishes;
the unlabelled `.work` PNG is preferred when present.

## Reviewing

- **Candidate selector** (Control / A / B / C) switches the candidate pane and
  the wipe candidate. Reference is always Control.
- **Side by side** shows Control and the selected candidate in two equal panes
  with one locked transform.
- **A/B wipe** shows Control and the selected candidate over the full frame
  with a draggable vertical divider (drag the handle; drag anywhere else to
  pan). If Control is selected, the wipe uses the last candidate you picked
  (A by default) and labels it.
- **Zoom & pan** are synchronized across both panes or both wipe layers:
  wheel zooms at the cursor, drag pans, **Fit / reset** returns to the whole
  frame. The readout shows the current zoom (`100%` = one image pixel per CSS
  pixel). Panning is clamped so the frame always covers the viewport.
- **Crops** (`Roof edges`, `Canopy`, `Street`) jump to **1:1 pixel scale**
  centred on the preset region and draw a dashed guide for the region. The
  preset regions are defined in `review-config.json`.
- **Dashboard veil** overlays the same sharp-cornered, translucent-white
  Unfolded-style layout on every image at once: thin top registration line,
  left translucent photo/data column, left hairlines, bottom market strip, and
  a mostly clear right 40% map aperture. Text placeholders are dark petrol.
  White fills are 0.35–0.55 opacity. It is a schematic legibility test, not a
  data display; the geometry is in `VEIL_SVG` in `review.js` and is identical
  for every image.

## Landmark workflow

`landmarks.json` starts empty (`points: []`) on purpose. To place the ten
landmarks described in `AI_MAP_EXPERIMENT.md` step 1 (junctions, distinctive
roof corners spread across the frame, the focus point):

1. Turn on **Edit landmarks** (this also forces Landmarks visible).
2. Click the image in any pane to add a numbered point. Clicks outside the
   frame are ignored with a message; every point is stored as normalized
   `x, y` in `0..1`.
3. Drag a marker (in either pane — the overlay is mirrored) to move it. For
   fine placement select the point and type `X` / `Y` in the editor
   (`0..1`, 4 decimals; values outside `0..1` are rejected and reverted).
4. Rename the point with **Label** (the row input or the selected-point
   field) and add a **Note** (e.g. `junction`, `roof corner`, `focus point`).
5. Select a point and press `Delete` (or its **Delete** button) to remove it.
6. Click **Export JSON** to download `landmarks.json`. Move the download into
   `docs/evidence/ai-map/review/landmarks.json` (replacing the placeholder
   file). When opened over http(s), or via **Load landmarks…**, the harness
   reads it back on load.

Edits are also mirrored to browser `localStorage` so a `file://` reload does
not lose work; status shows when points are edited but not yet exported.
On load, every point is validated: `x`/`y` must be finite numbers in `0..1`.
Invalid or out-of-range points are dropped and counted in the status line
(`N rejected (outside 0..1)`), and the renderer defensively refuses to draw
anything outside `0..1`.

Schema:

```json
{
  "imageWidth": 1440,
  "imageHeight": 833,
  "points": [
    { "id": "p1", "label": "Focus point", "x": 0.5, "y": 0.5, "note": "intended focus point" }
  ]
}
```

`x` and `y` are normalized to the frame: `0,0` is top-left, `1,1` is
bottom-right. `id` and `label` are auto-filled for new points; duplicate or
missing ids are reassigned on load.

## Editing `review-config.json`

```json
{
  "schema": "ai-map-review-config/1",
  "imageWidth": 1440,
  "imageHeight": 833,
  "images": {
    "control": { "label": "Control", "paths": ["../control/.work/01-app.png", "../control/01-app.png"] },
    "A": { "label": "A · Enhanced miniature", "paths": ["../candidate-A-enhanced.png"] },
    "B": { "label": "B · Architectural illustration", "paths": ["../candidate-B-illustration.png"] },
    "C": { "label": "C · Cinematic world", "paths": ["../candidate-C-cinematic.png"] }
  },
  "candidateOrder": ["control", "A", "B", "C"],
  "wipe": { "start": 0.5 },
  "cropPresets": [
    { "id": "roof-edges", "label": "Roof edges", "x": 0.30, "y": 0.41, "width": 0.16, "height": 0.18 }
  ]
}
```

- `imageWidth` / `imageHeight` are the logical frame size in pixels. The
  world is drawn at this size and transformed; `100%` zoom means one image
  pixel per CSS pixel.
- `images.<key>.paths` is tried in order; the first one that loads wins. A
  relative path is resolved against `review.html`. Add a second path for a
  fallback.
- `candidateOrder` controls selector order and the ← / → cycle. `control` is
  always present.
- `wipe.start` is the initial divider position as a fraction of the frame
  width (`0.02..0.98`).
- `cropPresets[]` define the crop buttons. Each needs
  `{ "id", "label", "x", "y", "width", "height" }` with normalized frame
  coordinates: `x, y` is the top-left corner of the region, `width, height`
  its size (`0..1`). Clicking a preset sets zoom to 1:1 (scale = 1) and
  centres the view on the region's centre (`x + width/2`, `y + height/2`),
  clamped so the image still covers the viewport. A dashed guide marks the
  region. The defaults point at plausible roof, canopy and street areas of
  the archived 1440x833 close view; adjust them once the control capture is
  in place. Values that are non-numeric or outside the frame are skipped and
  reported in the status line; if no valid preset remains, the defaults are
  used.

To pick edits up immediately: serve the folder over http(s), or click
**Load config…** after editing (under `file://`). `DEFAULT_CONFIG` at the top
of `review.js` mirrors the shipped JSON for the `file://` fallback — if you
change the defaults in the JSON and want them to apply on `file://` too, open
via **Load config…** (or keep `DEFAULT_CONFIG` in sync; it is a plain-object
copy of this file).

## Keyboard shortcuts

Shortcuts are ignored while typing in a text field (`input[type=text]`,
`textarea`, number fields, etc.).

| Key | Action |
| --- | --- |
| `←` / `→` | Previous / next candidate (updates selector, pane label and wipe label) |
| `Space` | Toggle Dashboard veil |
| `L` | Toggle landmark overlay |
| `0` | Reset zoom and pan to fit |
| `Delete` / `Backspace` | Delete the selected landmark (edit mode only) |
| `Esc` | Deselect the selected landmark (edit mode only) |

Mouse: wheel = zoom at cursor; drag = pan; drag the wipe handle = move divider;
in edit mode click = add point, drag marker = move point.

## Offline checks

No browser was launched to build or verify this harness (single-browser rule;
the control capture owns the browser). Verification is static:

- `node --check review.js` — passes.
- `review-config.json` and `landmarks.json` parse with `JSON.parse`; the
  landmarks file starts with `points: []`; every crop preset is inside `0..1`.
- Relative asset paths in `review-config.json` and in `DEFAULT_CONFIG` in
  `review.js` match and resolve to `../control/.work/01-app.png` (fallback
  `../control/01-app.png`), `../candidate-A-enhanced.png`,
  `../candidate-B-illustration.png`, `../candidate-C-cinematic.png`.
- Every element id referenced by `review.js` exists in `review.html`; the
  first-load fallback chain (`onerror` → next path → missing state) is present.
- No external URLs or imports in the HTML, CSS or JS.

Not verified here: live rendering and interaction in a real browser. Open
`review.html` once a browser is free to confirm the panes, wipe, veil,
markers and export behave as described.

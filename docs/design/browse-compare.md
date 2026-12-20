# Browse + Compare — design note

Status: design only, no production code. Mockup: [`browse-compare.html`](./browse-compare.html).
Screenshots: `./shots/` (1440 × 900 and 390 × 844).
Data: the staging Tulum payload (`/explore?city=tulum`, 145 listings, 14 priced) captured
2026-12-20. Every number and every string in the mockup comes from that payload; nothing is
invented. Where the payload cannot support the brief, the mockup shows what is real and this note
says what is missing (section 9).

---

## 1. What changes

| | Today | Proposed |
|---|---|---|
| Left rail | card list, hover/selected styling, no selection memory | same rail, 320 px, with compare checkboxes and a pinned compare tray |
| Right panel | listing detail, no compare affordance | same panel, header gains **Add to compare** / **In compare ✓ n** |
| Compare | none | full-width sheet under a reframed world strip, grid of picks, factual marks |
| Phone | detail sheet, no rail | bottom sheet with **Browse / Detail / Compare (n)** tabs and pair-paged compare |

The rail, panel, leader line, pins and type scale are the existing
`front/src/designs/atlas/design-explore.css` system. The mockup copies its tokens
(`--ce-ivory`, `--ce-rule-soft`, `--ce-warm`, `--ce-unit`, `--ce-bus`, panel gradient, `#0d1f25`
stage) rather than inventing a second look. The only new surfaces are the compare tray and the
compare sheet; both use the same panel material and the same hairline rules.

## 2. Desktop geometry (1440 × 900, header 67 px, stage 833 px)

Coordinates below are stage-relative (y = 0 under the header).

| Region | x | y | size |
|---|---|---|---|
| World plate | 0 | 0 | 1440 × 833 frame; the 1440 × 900 plate is cropped by a −36.85 px top offset |
| Rail (browse) | 0 | 0 | 320 × 833 |
| rail summary strip | 0 | 0 | 320 × 72 |
| rail controls | 0 | 72 | 320 × 54 |
| list head `RANKED · 14` | 0 | 126 | 320 × 26 |
| first row | 0 | 152 | 320 × 64 |
| tray (≥ 1 pick) | 0 | 777 | 320 × 56 |
| Right panel | 1060 | 0 | 380 × 833 |
| World strip (compare) | 0 | 0 | 1440 × 220 (26 % of 833) |
| Compare sheet | 0 | 220 | 1440 × 613 |
| sheet bar | 0 | 221 | 1440 × 40 (1 px top edge) |
| column header row | 0 | 261 | 1440 × 100, sticky |
| grid scroll viewport | 0 | 261 | 1440 × 516 (to y 777) |
| sheet footer (legend + actions) | 0 | 777 | 1440 × 56 |
| label column | 0 | 261 | 168 wide, sticky |
| pick columns | 168 + 318·k | 261 | 4 × 318 |

The rail is drawn at 320 px. The brief's `248 → 320` is read as the collapsed/expanded pair of the
same rail; nothing in this design depends on 248 px, so only 320 is drawn.

The compare sheet is an overlay, not a route-fragment replacement: the world stays mounted, the
rail and panel are hidden, the stage keeps its height, and closing the sheet restores both the
camera and the rail scroll/selection state.

**Picked pins stay at their real GPS.** The panel is opaque and starts at x 1060; on the
untransformed stage Mayan View's pin sits at x 1158, i.e. behind it. The mockup does not nudge that
pin to the panel edge — a pin sits where the listing is, or it is not drawn. Instead the camera
eases: one uniform transform on the plate, the dot layer and all four pins
(`x′ = 1.12x − 268.6`, `y′ = 1.12y − 15.5`, `transform-origin: 0 0`) moves the picked set into the
open band between rail (x 320) and panel (x 1060) without re-projecting anything. In S2 the four pin
boxes land inside x 329–1051, 9 px clear of the band at each edge; numbering, tooltips and the
leader follow the transformed position. A pin held at the panel edge with a "continues behind"
hairline was drawn in the previous revision and is rejected here: it put a pin where the listing is
not.

## 3. Rail

**Summary strip (72 px).** Three stats in one row, `104px 101px 114px` with hairline dividers,
label 10 px mono / value 15 px tabular:

- `MEDIAN FROM` → `$337,124` (region median, 14 of 145 priced)
- `DEVELOPMENTS` → `145`, with `14 priced` at 10 px under it
- `CHECKED` → `11 Dec 2026`

The brief's median **price per m²** cannot be drawn: the payload has no per-m² aggregate at region,
city or neighbourhood scope. The median that exists is a from-price. `CHECKED` takes the region
`asOfDisplay` and inherits the freshness rule — warm only when stale, so it is ivory here
(9 days old on 20 Dec 2026).

**Controls (54 px).** Town select (`Tulum`), `In view` switch with the count in the label, sort
select (`Price` · `Price / m²` · `Delivery` · `Bedrooms`). The drawn state is `Price` and
`In view 145` on, matching the brief's auto-on at City view. In the live payload the default sort is
`newest`; price sorting is a designed control, not an existing behaviour.

**Rows (64 px, virtualised).** 48 × 48 thumb, name 13 px, two mono 11 px lines, 20 px checkbox with
a 32 px hit target, 2 px selected border on the left, hover fills the row and raises its pin. Rows
with no photo get a hatched tile (never a stock image).

The brief asks for one 11 px data line: `from $X · 1–3 bd · Q4 2027`. At 320 px, minus 14 px
padding, a 48 px thumb, 10 px gaps and a 32 px checkbox hit target, the text box is 199 px — about
30 mono characters at 11 px. The real strings are 34–42 characters (`from $171,000 · 1–2 bd ·
Ready now` is 37; adding a delivery quarter or an ≈ badge makes it worse). So the row is drawn as
three lines inside the same 64 px:

```
Hygge                                    [ ]
from $171,000 · 1–2 bd
Ready now
```

Line 3 is delivery only; unpriced rows keep their real `priceDisplay` on line 2 and their
withholding reason on line 3 (`Price withdrawn`). Checked dates moved to the panel note and the
sheet's `FRESHNESS` group: `Stale · Under construction · Apr 2027` is 37 characters and cannot
share a 199 px line with a date, and `Stale · Under construction · Apr 2027` alone overflows too.
So a stale row is marked by colour and the word `Stale ·`; where the phase string is long the row
keeps `Stale ·` plus the date segment only (`itza-selva`: `Stale · Apr 2027`), since
`Stale · Under construction · Apr 2027` is 37 characters and overflows. Thirty characters is the
hard limit of the box and no drawn row truncates — every row is checked against its string length
at build time. Bedrooms missing in the payload drops the `· bd` segment rather than printing an
empty one.

**Grouping.** The rail sorts by the normalised USD ask. 14 rows have one. The other 131 sit below a
26 px mono divider `NOT RANKED · 131`, in payload order, each showing why: 75 `Price withdrawn`,
47 `No current exchange rate`, 9 `No price published`. Pick 4 (Sands Tulum) is one of those 131,
so the rail never re-sorts when it is picked: the tray is how a picked row below the fold stays
visible.

**Tray (56 px, from the first pick).** Numbered chips 1–4 in pick order (the same number as the
pin and the column), each with `×` to remove; the listing name is the chip's `title`/hover label,
because 320 px fits four numbered chips plus the button but not four names. `Compare (4)` opens
the sheet and is disabled below 2 with the hint `Pick 2–4`. The one-pick tray is proven twice: as a
small inset in S2, captioned as the one-pick state (same 56 px tray, `1` chip, `Pick 2–4`, disabled
`Compare (1)`), and on the phone in S4, where it is the live tray rather than an inset.

**Right panel.** Unchanged, plus one control under the header bar: `Add to compare` → `In compare ✓ n`.
The human's brief puts it in the header; the panel's two bar pills already measure 113 + 147 px plus a
gap in 379 px of usable width, so a third control with a 20 px box and a 10 px label does not fit on
that 44 px line. It sits in a 34 px row directly beneath the bar, spanning the panel edge to edge,
which keeps it in the header region and keeps the hit target at 34 px.
`n` is the pick order, so it matches the chip, pin and column. In the four-pick state the panel
reads `In compare ✓ 1` because Hygge is pick 1 — the number is the pick's place in the set, not a
count of picks; the count lives in the tray's `Compare (4)` and the phone tab's `(4)`. Removing
from the panel removes the chip.

## 4. Compare (desktop)

**World strip (220 px).** What is drawn in the mockup is a still plate standing in for the live 3D
world: there is no runtime, so the strip is a reframed capture of the asset the stage uses. In the
build the strip **is** the live world at that height, with the real pins in the 3D scene — not this
image. Everything here is geometry the build has to reproduce, not a request to ship a picture.

The plate is reframed, not re-rendered: scaled 1.35× about the stage origin and translated so the
four picks' bbox is centred with margin (`ox −435.4`, `oy −390.7` in stage px). Pins are the real
`markerPoints` percentages, so the strip inherits the app's own projection rather than a hand-placed
approximation. The picks land at x 312 / 672 / 1128 / 323, y 145 / 106 / 77 / 184, which keeps the
real geography: Hygge and Sands close together on the west side, 404 Tulum centre, Mayan View east.

**Bus.** Each pin drops vertically to its lane, runs horizontally to its column edge, then drops into
the sheet. H/V only, no diagonal, no bezier, no floating label over the map. Lanes are ordered by pin
y — not by pick number — so no vertical run crosses another lane: 404 at y 82, Mayan View 112, Hygge
152, Sands 192; column edges x 327 / 645 / 963 / 1281. The sheet's top border is lit for 28 px at each
landing (x 313 / 631 / 949 / 1267) so the line reads as entering its own column.

**Column header (100 px, sticky).** Photo 128 × 80 at the left (16:10; hatched tile with
`No photo published` when the listing has none), the pick number badge overlaid on the photo's
top-left corner, then name 13 px, `La Veleta · Condo` and `1–2 bd` in mono 11 px, `Open ↗`, and the
`×` remove button at the right. Nothing is left empty beside the photo: the text block starts at the
photo's right edge, so the 100 px row holds photo and identity on one line instead of stacking them.

**Fact rows.** 44 px by default. The `From price` row is 47 px because the qualifier takes a second
line in three columns; a long value wraps its own row only (Hygge's financing paragraph makes that
row 101 px). Qualifiers (`From`, `Fixed price`, `Source currency`) are a 10 px suffix on the same line
where the value leaves room and a second line where it does not. No value is truncated;
`Not published by the developer` is a value, not a blank.

**Groups,** in this order:

- `PRICE` — from price (+ published range in mono), price per m²
- `UNITS` — type, unit types, bedrooms, bathrooms, size, units
- `DELIVERY & TERMS` — delivery, developer, financing
- `LOCATION` — neighbourhood, straight-line to beach, straight-line to centre, location precision
- `NEIGHBOURHOOD` — published-price signal
- `FRESHNESS` — price status, price list, price status as of

The order is deliberate: the only wrapping cell (Hygge financing, 257 characters) belongs below the
fold, not in the first screenful. Group head notes carry the caveats that used to be wide rows — the
`LOCATION` note says the distances are estimates from the pin and `locationPrecision` is `unknown`
for all 145; the `NEIGHBOURHOOD` note says each neighbourhood is a single priced development; the
`FRESHNESS` note says `updatedAt` repeats the status date.

**Density.** 613 px sheet − 40 px bar − 56 px merged footer = a 516 px viewport. Header 100 + `PRICE`
head 22 + three price rows (47 + 45 + 44) + `UNITS` head 22 + five 44 px rows = 500 px, so **eight
fact rows are fully visible** (From price, Price per m², Published range, Type, Unit types, Bedrooms,
Bathrooms, Size) and `Units` peeks 17 px as the scroll cue. `#s3` is that frame; `#s3b` has the
scroller at its end (scrollTop 768 of 1,284 px of content) and shows DELIVERY & TERMS, LOCATION,
NEIGHBOURHOOD and FRESHNESS with the header still pinned at 261–361. The header is sticky; section
heads are not, so no head is ever pinned over rows that belong to the next group. Scrolling is
deliberate, not an overflow bug.

**Marks.** Lowest from price and lowest price per m². A mark is a text tag plus underline on the
value — never colour alone — and the footer legend names each one:

- `Lowest · USD` — Hygge, $171,000
- `Lowest / m² · USD` — 404 Tulum, USD 2,207

**Delivered-first rule.** `Earliest` compares future dates only. Once two or more picks are already
delivered the mark is suppressed, because "ready" is a state, not a date to rank; when no pick is
delivered it marks the earliest dated one. All four picks here are delivered (`Ready now`,
`Ready · Nov 2025`, `Ready · May 2026`, `Ready now`), so the sheet carries **no `Earliest` mark
anywhere**. The delivery group notes it once: `All four have delivered · no Earliest mark when every
pick is ready`. The previous revision marked Mayan View on phone S6 while Hygge was `Ready now`; that
is fixed.

**Mixed currency.** Sands publishes MXN 3,100,000 and MXN 31,345/m² and the payload has no current
exchange rate, so there is no sheet-wide lowest price or lowest price per m². The marks are scoped
`· USD`, Sands is captioned `Source currency`, the `PRICE` note states the scope, and the bar
subtitle carries the currency wording (`2 currencies · no current exchange rate · snapshot
14 Dec 2026`). Ranking Sands would require inventing a rate.

**Only differences.** A switch in the sheet bar hides any row where all picks agree. It is off in
the mockup; the logic is a pure filter over the same cells, so nothing else moves.

**Sheet material.** Flat, no blur. The lead rejected a `backdrop-filter` surface, so the sheet is
the phone sheet's denser fallback — `rgba(7,9,10,.975 → .945)`, no filter at all — over the pale
plate. At that opacity it still reads as one solid plane, which is what lets the legend and the
actions share a single bar.

**Footer (56 px, merged).** One bar, not a legend strip above a footer. Left: the shortened legend
`Marks are text + underline, never colour alone` · `Lowest` · `Lowest / m²` · `≈ straight-line` ·
`numbers = pick order`. Right: `Close (Esc)` ghost and coral `Ask about these (4)`. Nothing in the
bar is below 10 px and the legend does not wrap at 1440. "Picks persist across towns" is not printed
in the UI; it is behaviour, documented in section 7.

**Freshness rows.** `updatedAt` repeats `freshnessAsOf` for all four picks, so printing both would
show the same date twice per column (three times for 404 Tulum). The grid prints `Price list` and
`Price status as of` only, and the group head note says the duplicate was dropped rather than hidden
data.

**Closing.** `Close (Esc)` restores the camera and the rail exactly, including the pre-easing camera.
`Ask about these (4)` is the primary, coral, and opens the enquiry composer with the four picks
attached (local test sink only; no request leaves the page).

## 5. Phone (390 × 844, header 59 px, stage 785 px)

No rails. One sheet with tabs `Browse / Detail / Compare (n)` and snap points 30 % / 60 % / 92 % of
the stage.

- **Browse** (60 %, 471 px): the same 64 px rows, thumb, two mono lines, checkbox, `In view` and
  sort controls; the tray is replaced by the tab count.
- **Detail** (92 %, 722 px): the current phone detail plus `Add to compare` / `In compare ✓ 1` under
  the price line — same rule as desktop, where the numeral is the pick's order, not the pick count.
- **Compare** (sheet 70 %, world strip 30 % = 235 px): numbered pins on the strip; two value columns
  of equal width (178 px each); each fact label spans both columns above its pair, so there is no
  sticky label column on a 390 px screen. With more than two picks the pair pages sideways with a
  `1–2 of 4` pager. `Ask about these (4)` is pinned to the sheet bottom above the safe area. The
  delivered-first rule applies here too: all four picks are delivered, so no `Earliest` mark is drawn.
  The pair shown is `1 Hygge / 2 Mayan View`, both USD, so the note under `PRICE` says
  `No current exchange rate · snapshot 14 Dec 2026. Pair 1–2 are both USD; nothing is converted.`
  Paging to `3–4 of 4` would put Sands' MXN value beside 404 Tulum in the same two columns, still with
  no conversion; the pager is drawn, not wired, in the mockup.

Phone strip reprojection: the same plate layer scaled 1.97× and translated (`ox −261.4`,
`oy −599.0`), pins at x 34 / 176 / 357 / 38, y 138 / 44 / 85 / 191. As on desktop, the mockup's
strip is a still standing in for the live world; the build renders the live camera. No leader lines
on phone — at 390 px the bus would cost more attention than it explains, and the number badge does
the mapping.

## 6. Type, colour, motion

- Data text ≥ 11 px, labels ≥ 10 px. The current rail notes at 8 px are below the floor and are
  raised in this design.
- Values are tabular (`font-variant-numeric: tabular-nums`); mono for labels, dates, currency codes
  and the price-per-m² note.
- Colour never carries a mark on its own: `Lowest`, `Lowest /m²`, `Earliest` are words, the
  underline is decoration. `--ce-warm` marks stale/attention only.
- `prefers-reduced-motion: reduce` removes sheet and strip transitions; nothing depends on motion
  to be understood.

## 7. State and URL

- Selection and the compare set live in the URL (`?city=tulum&dev=hygge&compare=hygge,mayan-view,404-tulum,sands-tulum`),
  `noindex`. Picks persist across towns; the compare sheet is city-agnostic because each pick
  carries its own facts.
- Pick order is stable: the first pick is always chip 1 and column 1, and removing pick 2 renumbers
  3 and 4 rather than reordering.
- `Esc` closes compare, then clears selection. Focus returns to the row or the panel control that
  opened it.

## 8. The four picks (real values, as drawn)

| | 1 Hygge | 2 Mayan View | 3 404 Tulum | 4 Sands Tulum |
|---|---|---|---|---|
| price | From $171,000 | From $335,247 | $429,000 (not a from-price) | MXN 3,100,000 |
| published range | USD 171,000 – 304,000 | USD 335,247 – 424,645 | USD 429,000 | MXN 3,100,000 |
| per m² | USD 2,963 | USD 3,325 | USD 2,207 | MXN 31,345 |
| state / sheet | Fresh · 2 Sept 2026 | Fresh · 11 Dec 2026 | Stale · 11 Jun 2026 | Fresh · 11 Dec 2026 |
| delivery | Ready now | Ready · Nov 2025 | Ready · May 2026 | Ready now |
| type / unit types | Condo · 2 Bedrooms | Condo · — | Villa · — | Town · 2 Bedroom Townhouse |
| beds / baths | 1–2 / — | 2–3 / — | 4 / — | 2 / 2.5 |
| size | 605 – 1,244 ft² (56.2 – 115.6 m²) | 1,094 – 1,406 ft² (101.6 – 130.7 m²) | 2,092 ft² (194.4 m²) | 1,065 ft² (98.9 m²) |
| units | 32 | 15 | 28 | — |
| neighbourhood | La Veleta | El Mirador | — (prose says Region 10) | Region 15 |
| photo | gallery | none | none | gallery |
| checked | 30 Sept 2026 | 11 Dec 2026 | 11 Jun 2026 | 11 Dec 2026 |

Picks 1–3 are USD source-currency; pick 4 is MXN source-currency with `askUsd: null` and
`unavailableReason: "No current exchange rate"`. That is why Sands is the fourth pick and why it
also sits in the rail's `Not ranked` group.

All four delivery states are already delivered, so under the delivered-first rule the only marks in
the sheet are `Lowest · USD` (Hygge) and `Lowest / m² · USD` (404 Tulum). There is no `Earliest`
mark on desktop or phone, and no row claims a future delivery date that none of the four has.

## 9. What the data cannot support (reported, not faked)

1. **Median price per m²** — no aggregate exists at any scope. The strip shows the from-price median
   and says `MEDIAN FROM`.
2. **FX date as a conversion note** — `FX 2026-12-14` is real (`fxAsOf 2026-12-14T11:15:06Z`) but
   `fxRate` is `null` and `fxLine` reads `No current exchange rate`. The sheet bar therefore says
   `2 currencies · no current exchange rate · snapshot 14 Dec 2026` instead of `FX 2026-12-14`, and
   the lowest-price marks are scoped to USD.
3. **Approximate-location badge** — `locationPrecision` is `unknown` for all 145 listings; none is
   `approximate`. The ≈ badge exists in the design but no row can honestly carry it, so none does.
   Distances are therefore shown with `≈` and labelled as estimates from the pin, never as routed.
4. **Desktop one-line row** — arithmetic above: 320 px does not fit the brief's single 11 px line.
   Three lines are drawn in the same 64 px row.
5. **Structured facts missing** — 404 Tulum's 3 bathrooms, 357.48 m² lot and Region 10 label, and
   Sands' payment plan, exist only in authored prose. The grid prints
   `Not published by the developer` and names the prose values once in the group footnote. The fix
   is content-side: promote them to `facts`. The `Lot` row is hidden because it is null for all four
   picks, per the "null for all → hidden" rule.
6. **Neighbourhood comparison is mostly not a comparison** — La Veleta 1 of 7 priced, El Mirador 1
   of 1, Region 15 1 of 10 where the single price is a different development, Region 10 0 of 1.
   Every one of those is `status: single` / `unpriced`, so the row prints the count and the caveat
   rather than a market position.
7. **Thumbnails** — every home has `photo: null`; only six detail galleries have photos. The rail
   must read the first gallery photo until the payload exposes a row thumb. The mockup does exactly
   that for Hygge and treats the rest as hatched tiles.
8. **Plate resolution** — the town plate asset stops at 1600 px wide. The compare strip scales it
   1.35× (phone 1.97×), which is a mild upscale. A 2400 px plate would be needed for a pin-sharp
   still; the build has no such limit because it renders the world, not the image.
9. **The map here is a still, not the product** — every map background in the mockup, including the
   desktop and phone compare strips, is a still capture of the plate standing in for the live 3D
   world. In the build the strip is the live world camera at that height, with the real pins in the
   scene and the camera easing described in section 2. Nothing in this note proposes shipping a
   picture or faking the pin positions.
10. **Live default sort** — the payload's live filter is `sort: "newest"`, `Showing 12 of 145`. Price
    sort is a designed control, not existing behaviour; the note in section 3 says so.

## 10. Component change list (implementation, not done here)

- `ExploreDashboard.astro`: rail summary/controls/tray markup, per-row checkbox, worker-safe
  virtualisation hook, compare sheet markup (100 px sticky head, 44 px rows, merged footer).
- `design-explore.css`: tray, compare sheet and grid, marks, phone tabs and pair pager; flat sheet
  with no `backdrop-filter`; 220 px strip; raise 8 px notes to 10/11 px.
- `Explore.astro` / explore-page types: `compare` query param, pick order array, sheet open state,
  camera snapshot/restore, and the eased camera transform that keeps picked pins in the band between
  rail and panel (section 2).
- `leader-router.ts`: strip mode — lane per pin ordered by pin y, H/V run to the column edge, drop at
  strip height instead of row-to-pin.
- Payload: row thumb, per-m² aggregate, promoted facts (baths, lot, neighbourhood label, payment
  plan), delivery dates for `Ready now` listings, and either an FX rate or an explicit "not rankable
  across currencies" flag.

## 11. Acceptance checks run

Built as one self-contained HTML file (232,840 bytes, 14 local assets, no network). Every number
below was measured in the live document with Playwright/Chromium at 1440 × 900 and 390 × 844, with
`prefers-reduced-motion: reduce` on, against the same build the screenshots were taken from.

**Capture.** The seven hashes (`#s1`–`#s6`, `#s3b`) plus the stacked overview: every frame reported
`single: true`, `overflowX: 0`, and no failed request (both fonts, all twelve images). Frames are
1440 × 900 and 390 × 844; the stage rects are the ones section 2 specifies (rail 0,67 320 × 833;
S3 sheet 0,287 1440 × 613; phone sheets at 373 / 122 / 294, heights 471 / 722 / 550).

**Rail (S1).** Summary 72 px with grid columns `104px 101px 114px`; values 15 px (line-height
17.25 px), labels 10 px, no text overflow. Controls 54 px (139–193), list head 26 px (193–219),
first row 219–283. 145 rows. The selected row is 283–347 with `inset 2px 0` in
`rgb(242, 163, 119)`; name 13 px, both mono lines 11 px, checkbox 32 × 32, thumbnail 48 × 48.
Zero of 145 rows clips a line (`scrollWidth == clientWidth` on every name and data line); the list
is 9,317 px of content in a 681 px viewport.

**Tray and pins (S2).** Tray at y 844, 320 × 56; four 33 × 30 chips numbered 1–4; `Compare (4)`
enabled; no clipped row in this state either. Panel toggle filled warm `rgb(242, 163, 119)` and
labelled `In compare ✓ 1`. The stage carries 128 neutral dots and four numbered pins with the eased
camera on: computed transform `matrix(1.12, 0, 0, 1.12, -268.6, -15.5)` on plate, dots and pins, and
the four pin boxes span x 329–1051 inside the 320–1060 band (9 px clear at each edge). No pin is
clamped to the panel edge and there is no "continues behind" hairline. The one-pick inset is
306 × 73 at 336,810 with a `1` chip, `Pick 2–4`, and `Compare (1)` disabled.

**Sheet (S3).** Sheet 613 px from y 287 (220 px world strip); bar 40 px at 288 with
`4 picks · 2 currencies · no current exchange rate · snapshot 14 Dec 2026` and the
`Only differences` switch; grid viewport 328–844 (516 px) over 1,284 px of content. Columns
`168px 318px ×4` = 1440. Header row 100 px sticky at 328–428 with a 128 × 80 photo at 179,338
(16:10); label column 168 px sticky at x 0. Four 28 px lit edges land at x 313 / 631 / 949 / 1267.
The four bus polylines measure exactly as drawn:
`311.9,145.3 311.9,152 327,152 327,220` · `1128.2,106.5 1128.2,112 645,112 645,220` ·
`671.5,76.6 671.5,82 963,82 963,220` · `322.8,183.5 322.8,192 1281,192 1281,220`, each in its own
lane so no riser crosses another. **Eight fact rows are fully in view** (From price, Price per m²,
Published range, Type, Unit types, Bedrooms, Bathrooms, Size) and `Units` peeks 17 px. Row heights
45 / 45 / 44 / 44 / 44 / 44 / 44 / 44 / 44. Footer 56 px at 844, legend `Marks are text + underline,
never colour alone · Lowest · Lowest / m² · ≈ straight-line · numbers = pick order` with zero
overflow, then `Close (Esc)` at 1156 × 99 and coral `Ask about these (4)` at 1265 × 159. Sheet
computed `backdrop-filter: none` over `rgba(7,9,10,.975 → .945)`.

**Sheet scrolled (S3b).** Scroller at its maximum 768 px: header still 328–428 and label column
still x 0; group order PRICE → UNITS → DELIVERY & TERMS → LOCATION → NEIGHBOURHOOD → FRESHNESS, with
LOCATION at y 340, NEIGHBOURHOOD 537 and FRESHNESS 691, all below the pinned header, so no group head
sits over rows that belong to the next group. Hygge's 257-character financing paragraph prints whole
(101 px cell, no clamp, ends "on outstanding balances.") and is below the fold by design. Footer
unchanged.

**Phone.** `overflowX: 0` in all three states. S4: sheet 471 px (60 % of the 785 px stage) at 373,
rows still 64 px with 48 px thumb and 32 px checkbox/target, `Compare (1)` disabled, one numbered pin
above the sheet, no pager. S5: sheet 722 px (92 %) at 122, 63 px strip, no pin, `In compare ✓ 1`.
S6: sheet 550 px at 294, strip 235 px = 30 % of the stage, pins 1–4, two 178 px columns, pager
`1–2 of 4`, pair `1 Hygge / 2 Mayan View`, sticky `Ask about these (4)` at 788 × 390 × 56. The sheet
carries `earliest: false` and exactly one mark, `Lowest · USD`; the neutral
`Not published by the developer` cell is present.

**Type floor.** No visible text in the rendered frame is below 10 px (`below10` empty across every
text node with a box). The smallest declarations are 10 px labels, notes and glyph slots (`▾`, `×`,
the qualifier suffix, the `USD`/`ft²` switch, panel pills); data is ≥ 11 px, the row name 13 px,
summary values 15 px. Both faces load (`JetBrains Mono`, `Space Grotesk`, `document.fonts.check`
true, two faces).

**Data.** 145 rail rows in each desktop frame; 14 ranked above `Not ranked · 131`; withheld
reasons 75 / 47 / 9; the only marks are `Lowest · USD` (Hygge) and `Lowest / m² · USD` (404 Tulum) —
no `Earliest` mark anywhere, because all four picks are delivered; the word appears once, in the
delivery group note `All four have delivered · no Earliest mark when every pick is ready`; 11
`Not published by the developer` cells; no `FX 2026-12-14` string anywhere (section 9.2 explains
why); the MXN snapshot note once; and `$337,124` / `11 Dec 2026` in both summary strips.

Not run: no Lighthouse or PSI measurement on this shared machine (a score or TBT here would be
wrong); no interaction beyond the seven hash states; nothing deployed, uploaded, published or
pushed.

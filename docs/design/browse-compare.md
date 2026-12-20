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
| World plate | 0 | 0 | 1440 × 833, `object-fit: cover; object-position: 50% 55%` |
| Rail (browse) | 0 | 0 | 320 × 833 |
| rail summary strip | 0 | 0 | 320 × 72 |
| rail controls | 0 | 72 | 320 × 54 |
| list head `RANKED · 14` | 0 | 126 | 320 × 26 |
| first row | 0 | 152 | 320 × 64 |
| tray (≥ 1 pick) | 0 | 777 | 320 × 56 |
| Right panel | 1060 | 0 | 380 × 833 |
| World strip (compare) | 0 | 0 | 1440 × 300 (36 % of 833) |
| Compare sheet | 0 | 300 | 1440 × 533 |
| sheet bar | 0 | 300 | 1440 × 40 |
| column header row | 0 | 340 | 1440 × 176 |
| grid scroll viewport | 0 | 340 | 1440 × 413 (to y 753) |
| legend strip | 0 | 753 | 1440 × 24 |
| sheet footer | 0 | 777 | 1440 × 56 |
| label column | 0 | 340 | 168 wide, sticky |
| pick columns | 168 + 318·k | 340 | 4 × 318 |

The rail is drawn at 320 px. The brief's `248 → 320` is read as the collapsed/expanded pair of the
same rail; nothing in this design depends on 248 px, so only 320 is drawn.

The compare sheet is an overlay, not a route-fragment replacement: the world stays mounted, the
rail and panel are hidden, the stage keeps its height, and closing the sheet restores both the
camera and the rail scroll/selection state.

**One pin is occluded in browse.** The panel is opaque and starts at x 1060; Mayan View's pin is at
x 1158, because the app draws every pin on the untransformed stage and does not offset the world when
the panel opens (`--ce-left: 248px`, `--ce-right: 380px`, and no pan rule). Moving the pin would be a
lie about where the listing is, so the mockup holds the pin at the panel edge (x 1042) with a short
warm hairline that says it continues behind the panel, and the tooltip states it. This is the only
place the design departs from the brief's "numbered pins" wording; the alternative — leaving it fully
hidden — makes the tray say 4 while the map shows 3.

## 3. Rail

**Summary strip (72 px).** Three stats in one row, `104px 101px 1fr` with hairline dividers,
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
the sheet and is disabled below 2 with the hint `Pick 2–4`. The one-pick tray is proven on the
phone (S4, `Compare (1)` off with the hint visible beside it); no desktop frame is drawn with
exactly one pick, so on desktop that disabled 56 px tray exists in the markup and is not shown in
the six states.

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

**World strip (300 px).** The plate is reframed, not re-rendered: the same plate layer is scaled
1.35× about the stage origin and translated so the four picks' bbox is centred with margin
(`ox −435.4`, `oy −390.7` in stage px). Pins are the real `markerPoints` percentages, so the strip
inherits the app's own projection rather than a hand-placed approximation. The four picks land at
x 312 / 672 / 1128 / 323, y 145 / 76 / 107 / 184, which keeps the real geography: Hygge and Sands
close together on the west side, 404 Tulum centre, Mayan View east.

**Bus.** Each pin drops vertically to its lane, runs horizontally to its column centre, then drops
into the sheet. H/V only, 14 px lane pitch (`--ce-bus`), lanes at y 236 / 250 / 264 / 278, column
centres x 327 / 645 / 963 / 1281. Lanes are assigned in pick order. The sheet's top border is lit
for 28 px at each landing so the line reads as entering its own column. No diagonal, no
bezier, no floating label over the map.

**Grid.** Sticky label column 168 px, one column per pick at 318 px. Sticky header per pick: 192 ×
120 photo (16:10; hatched tile when the listing has none), number badge, name, `Open`, `×`. Rows are
grouped by mono section heads:

- `PRICE` — from price (+ published range in mono), price per m²
- `DELIVERY & TERMS` — delivery, financing
- `UNITS` — type, unit types, bedrooms, bathrooms, size, units
- `LOCATION` — neighbourhood, straight-line to beach, straight-line to centre, location precision
- `NEIGHBOURHOOD` — published-price signal
- `FRESHNESS` — price status, price list date, last checked

The sheet is 533 px tall: bar 40 px (y 300–340), scrolling grid viewport 413 px (y 340–753), legend
24 px (753–777), footer 56 px (777–833). One capture (`#s3`) shows the top of the grid — PRICE and
the start of DELIVERY & TERMS; a second (`#s3b`) shows the same frame with the scroller at the end,
so FRESHNESS and the stale date are visible. The header row, legend and footer stay put in both;
section heads scroll with their own group, so a head is never pinned over rows that belong to the
next section. Scrolling is deliberate, not an overflow bug.

**Marks.** Lowest from price, lowest price per m², earliest dated delivery. A mark is a text tag
plus a subtle underline on the value — never colour alone. Corresponding statements appear in the
legend strip and in the footer:

- `Lowest · USD` — Hygge, $171,000
- `Lowest /m² · USD` — 404 Tulum, USD 2,207
- `Earliest` — Mayan View, `Ready · Nov 2025`

`Ready now` has no date, so Hygge and Sands cannot be ranked by delivery; they are shown unranked
with that stated once under the delivery rows.

**Mixed currency.** Sands publishes MXN 3,100,000 and MXN 31,345/m² and the payload has no current
exchange rate, so there is no sheet-wide lowest price or lowest price per m². The marks are scoped
`· USD` and the price group states the scope. Ranking Sands would require inventing a rate.

**Only differences.** A switch in the sheet bar hides any row where all picks agree. It is off in
the mockup; the logic is a pure filter over the same cells, so nothing else moves.

**Sheet material.** The app's panel gradient tops out at `rgba(7,9,10,.88)` and its densest
in-system sub-surface (`.ld__bar`) is `rgba(7,9,10,.94)`. Over the pale map, `.88` let shoreline and
road texture read through the columns, so the sheet uses `.975 → .945` plus
`backdrop-filter: blur(10px) saturate(.85)` — the same "denser surface over a busy plate" move as the
phone sheet (`.965 → .93`). Both numbers are in-system precedents, not a new material; the blur is
one step above `.cw__compare`'s `blur(3px)`. If the lead prefers no blur, the fallback is the phone
sheet's `.965/.93` with no filter, which still reads clean at 1440.

**Freshness rows.** `updatedAt` repeats `freshnessAsOf` for all four picks, so printing both would
show the same date twice per column (three times for 404 Tulum). The grid prints `Price list` and
`Price status as of` only, and a footnote says the duplicate was dropped rather than hidden data.

**Closing.** `Close (Esc)` restores the camera and the rail exactly. `Ask about these (4)` is the
primary, coral, and opens the enquiry composer with the four picks attached (local test sink only;
no request leaves the page).

## 5. Phone (390 × 844, header 59 px, stage 785 px)

No rails. One sheet with tabs `Browse / Detail / Compare (n)` and snap points 30 % / 60 % / 92 % of
the stage.

- **Browse** (60 %, 471 px): the same 64 px rows, thumb, two mono lines, checkbox, `In view` and
  sort controls; the tray is replaced by the tab count.
- **Detail** (92 %, 722 px): the current phone detail plus `Add to compare` / `In compare ✓ 1` under
  the price line — same rule as desktop, where the numeral is the pick's order, not the pick count.
- **Compare** (sheet 70 %, world strip 30 % = 235 px): numbered pins on the strip; two value columns
  of equal width; each fact label spans both columns above its pair, so there is no sticky label
  column on a 390 px screen. With more than two picks the pair pages sideways with a `1–2 of 4`
  pager. `Ask about these (4)` is pinned to the sheet bottom above the safe area.

Phone strip reprojection: the same plate layer scaled 1.97× and translated (`ox −261.4`,
`oy −599.0`), pins at x 34 / 176 / 357 / 38, y 138 / 44 / 85 / 191. No leader lines on phone — at
390 px the bus would cost more attention than it explains, and the number badge does the mapping.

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

## 9. What the data cannot support (reported, not faked)

1. **Median price per m²** — no aggregate exists at any scope. The strip shows the from-price median
   and says `MEDIAN FROM`.
2. **FX date as a conversion note** — `FX 2026-12-14` is real (`fxAsOf 2026-12-14T11:15:06Z`) but
   `fxRate` is `null` and `fxLine` reads `No current exchange rate`. The sheet therefore says
   `No current exchange rate · snapshot 14 Dec 2026` instead of `FX 2026-12-14`, and the lowest-price
   marks are scoped to USD.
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
   strip.
9. **Live default sort** — the payload's live filter is `sort: "newest"`, `Showing 12 of 145`. Price
   sort is a designed control, not existing behaviour; the note in section 3 says so.

## 10. Component change list (implementation, not done here)

- `ExploreDashboard.astro`: rail summary/controls/tray markup, per-row checkbox, worker-safe
  virtualisation hook, strip mount for compare.
- `design-explore.css`: tray, compare sheet, grid, marks, phone tabs and pair pager; raise 8 px notes
  to 10/11 px.
- `Explore.astro` / explore-page types: `compare` query param, pick order array, sheet open state,
  camera snapshot/restore.
- `leader-router.ts`: strip mode — route from pin to column centre with H/V lanes instead of
  row-to-pin.
- Payload: row thumb, per-m² aggregate, promoted facts (baths, lot, neighbourhood label, payment
  plan), and either an FX rate or an explicit "not rankable across currencies" flag.

## 11. Acceptance checks run

Built as one self-contained HTML file (229,751 bytes, 14 local assets, no network). Every number
below was measured in the live document with Playwright/Chromium at 1440 × 900 and 390 × 844, with
`prefers-reduced-motion: reduce` on, against the same build the screenshots were taken from.

**Capture.** The seven hashes (`#s1`–`#s6`, `#s3b`) plus the stacked overview: every frame reported
`single: true`, `overflowX: 0`, and no failed request (both fonts, all twelve images). Frames are
1440 × 900 and 390 × 844; the six desktop/phone stage rects are the ones section 2 specifies (rail
0,67 320 × 833; S3 sheet 0,367 1440 × 533; phone sheets at 373 / 122 / 294, heights 471 / 722 / 550).

**Rail (S1).** Summary 72 px with grid columns `104px 101px 114px`; values 15 px (line-height
17.25 px), labels 10 px, no text overflow. Controls 54 px (139–193), list head 26 px (193–219),
first row 219–283. 145 rows. The selected row is 283–347 with `inset 2px 0` in
`rgb(242, 163, 119)`; name 13 px, both mono lines 11 px, checkbox 32 × 32, thumbnail 48 × 48.
Zero of 145 rows clips a line (`scrollWidth == clientWidth` on every name and data line); the list
is 9,317 px of content in a 681 px viewport.

**Tray and pins (S2).** Tray at y 844, 320 × 56; four 33 × 30 chips numbered 1–4; `Compare (4)`
enabled; no clipped row in this state either. Panel toggle filled warm `rgb(242, 163, 119)` and
labelled `In compare ✓ 1`. The stage carries 128 neutral dots and four numbered pins; pin 2 is
held at x 1031 with its warm edge hairline and title, the one allowed departure from a free pin,
because the panel starts at x 1060 and the app does not pan the world on open.

**Sheet (S3).** Sheet 533 px from y 367 (300 px world strip); bar 40 px; grid viewport 408–820
(412 px) over 1,678 px of content (4.07 screens). Columns `168px 318px ×4` = 1440. Header row
176 px sticky at top 408 with a 192 × 120 photo (16:10); label column 168 px sticky at x 0. Four
28 px lit edges land at x 313 / 631 / 949 / 1267. The four bus polylines measure exactly as drawn:
`311.9,145.3 311.9,236 327,236 327,300` · `1128.2,106.5 1128.2,250 645,250 645,300` ·
`671.5,76.6 671.5,264 963,264 963,300` · `322.8,183.5 322.8,278 1281,278 1281,300` (pick 4's
riser crosses pick 1's lane once — the only T-crossing). Legend 24 px at 821, its last text bottom
at 837 so nothing is clipped by the 844 footer line; footer 56 px with `Close (Esc)` and coral
`Ask about these (4)`; rail and panel absent.

**Sheet scrolled (S3b).** Scroller at its maximum 1,266 px: header still 408–584 and label column
still x 0; group order PRICE → FRESHNESS, with the FRESHNESS head at y 634, below the pinned
header, so no group head is pinned over its rows. Hygge's 257-character financing paragraph prints
whole (104 px cell, `overflow: visible`, ends "on outstanding balances."); legend and footer
unchanged.

**Phone.** `overflowX: 0` in all three states. S4: sheet 471 px (60 % of the 785 px stage), rows
still 64 px with 48 px thumb and 32 px checkbox/target, `Compare (1)` disabled, one numbered pin
above the sheet, no pager. S5: sheet 722 px (92 %), 63 px strip, no pin, `In compare ✓ 1`.
S6: sheet 550 px, strip 235 px = 30 % of the stage, pins 1–4, two 178 px columns, pager
`1–2 of 4`, pair `1 Hygge / 2 Mayan View`, sticky `Ask about these (4)` at 788 × 390 × 56, and the
neutral `Not published by the developer` cell present.

**Type floor.** No visible text in the rendered frame is below 10 px (`below10` empty across every
text node with a box). The smallest declarations are 10 px labels, notes and glyph slots (`▾`, `×`,
the `USD`/`ft²` switch, panel pills); data is ≥ 11 px, the row name 13 px, summary values 15 px.
Both faces load (`JetBrains Mono`, `Space Grotesk`, `document.fonts.check` true, two faces).

**Data.** 145 rail rows in each desktop frame; 14 ranked above `Not ranked · 131`; withheld
reasons 75 / 47 / 9; `Lowest · USD` and `Lowest / m² · USD` scoped to picks 1–3, `Earliest` on
Mayan View, 15 `Not published by the developer` cells, no `FX 2026-12-14` string anywhere (section
9.2 explains why), the MXN snapshot note once, and `$337,124` / `11 Dec 2026` in both summary
strips.

Not run: no Lighthouse or PSI measurement on this shared machine (a score or TBT here would be
wrong); no interaction beyond the seven hash states; nothing deployed, uploaded, published or
pushed.

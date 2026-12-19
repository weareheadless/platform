# Dashboard UX build spec — decision surfaces

Status: implementation spec for a coding AI. Supersedes the Today, SEO and recommendation-detail
layouts in `DASHBOARD-DESIGN-PLAN.md`. The shared shell, Analytics view and data-honesty rules
stay.

This document is deliberately explicit: every window has its route, data, component tree,
desktop and mobile layout, states, copy, CSS contract, tests and acceptance checks. A coding AI
should be able to implement it without inventing hierarchy.

---

## 1. Diagnosis

### Today

- `.feed-pinned` is a full-width bone-white block containing three complete decision cards.
  It is the brightest object on the screen and the least scannable.
- Each card repeats lane, state, date, title, preview, “Why”, “Next”, actions and a rating form.
  The one thing to do is not visually different from the two after it.
- The white surface reads as a document. The workspace reads as an instrument. They fight.
- The page answers “what happened” before “what should I do”.

### SEO

- The board is a six-column table. “Priority” is a bare number and is often “No score”, so the
  column is noise.
- “Evidence” is the word “Measured”, not the query, impressions, clicks or position that
  produced the recommendation.
- Rows cannot be compared, the order cannot be understood, and opening one is a leap.
- On mobile the table becomes a stack of labels with no hierarchy.

### Recommendation detail

- Every section is open at once: header, search table, rationale, change, success, decision
  panel, executions, target queries, latest check, copy prompt.
- The same story is told four times: summary, rationale, action, success.
- System words leak through: “evidence class”, “execution”, “verdict”, “target queries”.
- The primary action competes with caveats, run status, a second link and a large copy section.
- There is no progressive disclosure, so the reader scrolls instead of deciding.

### System-wide

- No single primary action per surface.
- Too many labels at the same weight.
- Everything is expanded because it can be.
- “Sexy” was treated as gradients and depth. It is confidence: one clear thing, one obvious
  action, the rest quiet and available.

---

## 2. Design thesis

**One decision, one proof, one action.**

Every window answers, in this order:

1. What should I do?
2. Why should I do it now?
3. What happens if I click?
4. How will we know it worked?

Anything that does not answer one of those is a disclosure, a detail page, or removed.

The visual target is a **studio instrument**: dark, precise, calm, with one warm signal where a
person must act.

---

## 3. Global rules

- One primary action per view. A second action is quiet. Everything else is a link or a
  disclosure.
- A card has at most three text blocks: title, one supporting sentence, one proof row.
- No card shows a paragraph plus a table plus a second paragraph.
- Every number carries its source and window: “390 impressions · Google · 28 days”.
- No label that repeats the title.
- A disclosure summary states the count: “See all 14 queries”, “Previous attempts (2)”.
- On mobile the primary action is reachable without scrolling past the explanation.
- All technical strings remain available, one disclosure away.
- No new per-tenant flag, env var or credential.

### Viewports

Design and test at:

- 1440 × 960 desktop
- 1024 × 768 small laptop
- 768 × 1024 tablet
- 390 × 844 phone

Breakpoints:

- `>= 1200px`: full two-pane layouts.
- `1024–1199px`: two-pane with narrower preview; Today hero image 32%.
- `768–1023px`: single column; SEO preview hidden; Today hero image above text.
- `< 768px`: single column, 16px page padding, bottom action bar on detail, no horizontal
  tables outside disclosures.

### Type

- Display: 1.5rem Today hero, 1.35rem detail title, 1.05rem SEO row title.
- Body: 0.9375rem / 1.55.
- Label: 0.6875rem mono, uppercase, tracking 0.1em.
- Maximum three sizes in one card.

### Color and surface

- Canvas `#0b0d12`; one cyan/violet radial.
- Decision card `linear-gradient(160deg, #1d2430, #111620)`, 2px cyan-to-violet spine on the
  left, inset top highlight, one soft shadow.
- Paper `#f1f0e9` only for newsletter email previews and the small “Do this” note in the detail.
- Never a full-width pale panel.
- Accent: cyan for the primary action, amber for “needs you”, violet for evidence/priority
  “Next”. No more than two accents in a card.

### Motion

- Card hover: `translateY(-2px)` + shadow, 320ms `cubic-bezier(.22,.8,.25,1)`.
- One stagger on the Today hero and output strip. No entry animation on every row.
- `prefers-reduced-motion: reduce` removes all animation and transition.

---

## 4. Window 1 — Today

### Route

`/c/:customerId/site/:siteId` (`FeedView`). `/c/:customerId/feed` resolves the newest site and
redirects.

### Data

From `apps/web/src/lib/feed.ts`:

```ts
type FeedEntry = {
  id: string;
  source: "item" | "research" | "message" | "publish" | "numbers";
  at: string;
  needsYou: boolean;
  impact: number;
  filters: FeedFilter[];
  title: string;
  why: string | null;
  what: string | null;
  preview: FeedPreview;
  actions: FeedAction[];
  advanced: { label: string; value: string }[];
  rating?: { findingId: string; rating: Rating | null; reason: string | null };
};

type FeedPreview = {
  kind: "social" | "article" | "newsletter" | "page-change" | "message" | "publish" | "numbers" | "research";
  title?: string | null;
  mediaUrl?: string | null;
  mediaKind?: string | null;
  lines?: string;
  before?: string | null;
  after?: string | null;
  from?: string;
  query?: string;
  position?: number | null;
  previousPosition?: number | null;
  impressions?: number;
  clicks?: number;
  collection?: string;
  action?: string;
};
```

`FeedView` already receives `pinned`, `stream`, `items`, `board`, `pulse`, `publishedTotal`.
Use:

- `hero = pinned[0]`
- `queue = pinned.slice(1, 3)`
- `remaining = pinned.length - 1 - queue.length`
- `output = publishedItems.slice(0, 3)`
- `activity = stream.slice(0, 6)` when `filter === "all"`

### Component tree

```
<FeedView>
  <TodayHeader />
  <PulseBar />
  <DecisionHero entry={hero} />
  <DecisionQueue entries={queue} remaining={remaining} />
  <OutputStrip items={output} />
  <ActivityList entries={activity} />   // compact rows, not cards
  <MattersPanel />
  <AdvancedToggle />
</FeedView>
```

### 4.1 `TodayHeader`

- `<h1>Today</h1>` 1.5rem.
- Status line: “3 things need you · 16 updates” or “Nothing needs you · 16 updates”.
- Date on the right at desktop: “Tue 8 Dec”. Hidden on mobile if it wraps.
- No other counts here. Counts belong to `PulseBar`.

### 4.2 `PulseBar`

One 44px strip, four links:

```
18 open · 8 clicks · 495 sessions · 3 published
```

- Each item: label 0.6875 mono muted, value 0.875 mono bright.
- Separator: 1px `#ffffff10`, 12px gap.
- Links: `/seo`, `/analytics`, `/analytics`, `/content?view=published`.
- Missing value: `—` with the label “not measured”; never `0`.
- Mobile: one horizontal line, `overflow-x: auto`, `scroll-snap-type: x proximity`, no wrap.
- Remove the four `.pulse-card` boxes and their gradients.

### 4.3 `DecisionHero`

**Purpose:** the one thing to do now.

**Props:**

```ts
type DecisionHeroProps = {
  entry: FeedEntry;
  customerId: string;
  siteId: string | null;
  basePath: string;
};
```

**Anatomy:**

```
<article class="decision-hero" data-source={entry.source} data-kind={preview.kind}>
  <div class="decision-hero-main">
    <p class="decision-eyebrow">{lane} · {state} · {day}</p>
    <h2 class="decision-title">{title}</h2>
    <p class="decision-why">{why or one-line preview}</p>
    <div class="decision-proof">{proof chips, max 3}</div>
    <div class="decision-actions">
      <Link class="btn" href={detailHref}>{primaryLabel} <span class="btn-arrow">→</span></Link>
      <Link class="quiet-link" href={dismissHref}>Not now</Link>
    </div>
  </div>
  {media ? <div class="decision-hero-media"><img/></div> : null}
</article>
```

- The title is a link to `detailHref`; the card itself is not a nested link.
- The primary CTA is a real link. The “Not now” is a quiet link to the same detail page with a
  `?defer=1` query? Do not implement a fake dismiss. “Not now” links to the detail page’s
  “Previous attempts”/defer action only if a real action exists; otherwise omit it.
  **Decision:** only render “Not now” when `entry.actions` contains a quiet action; otherwise
  render one primary CTA and a “See all waiting” link. Do not invent a dismiss.
- `detailHref`:
  - `source === "item"` → `${base}/content?view=...` is not a detail. The item has no detail
    page. Use the primary action href if present; otherwise `${base}/content?view=waiting`.
  - `source === "research"` → the research detail href in `entry.actions`.
  - `source === "numbers"` → `${base}/analytics`.
  - `source === "publish"` → `${base}/content?view=published`.
  - `source === "message"` → the message href in `entry.actions`.
  - An opportunity-backed entry → `${base}/opportunities/${id}` if the action href points
    there; otherwise the first primary action.
- Primary label by kind:
  - newsletter → “Open in HubSpot”
  - article → “Review article”
  - social → “Review post”
  - page-change → “Review change”
  - research → “Review finding”
  - numbers → “See the numbers”
  - publish → “See what went out”
  - message → “Read the message”
- Proof chips (max 3):
  - numbers: `position`, `impressions`, `clicks` with source “Google”.
  - research: `query` (truncate 40ch), `impressions`, `position`.
  - item/social: `lane`, `state`, `day`; no fake metrics.
  - newsletter: `lane`, `state`, `day`; plus “2 options” only if the data has it.
  - publish: `collection`, `day`.
  - page-change: `before → after` is a two-line block, not a chip; use `what` as the proof.
- Media:
  - social/article with `mediaUrl`: 38% width on desktop, 16:10, `object-fit: cover`, right
    side, rounded 16px. On mobile: full width above the text, 16:9.
  - video: `<video controls preload="metadata">`, muted? No autoplay.
  - no media: no media column; the card is full width text.
- Sizes:
  - Card padding 22px 24px; min-height 220px; max-height 320px on desktop.
  - Title `clamp(1.25rem, 2vw, 1.55rem)`, line-height 1.2, max 2 lines (`-webkit-line-clamp: 2`).
  - Why 0.9375rem, max 2 lines.
  - CTA 44px min height.
- No rating form. No “Next” paragraph. No “Details” disclosure. The detail page owns those.

**Source variants:**

- Newsletter: eyebrow “Newsletter · Ready”; title is the subject; why is “Written and laid out
  in HubSpot. Open it, read it, then send.”; CTA “Open in HubSpot”; a small `Featured: The
  Village` line if the entry advanced data has it.
- Social with image: image right; title is the caption’s first line; why is the first sentence
  of the body; CTA “Review post”.
- Article: no image unless supplied; title; why is “Written and checked. It goes live when you
  approve it.”; CTA “Review article”.
- SEO recommendation: eyebrow “SEO · Measured · New”; title; why is the one-sentence summary;
  proof chips from the brief; CTA “Review change”.
- Research: eyebrow “Research · Google”; title is the query or finding; proof chips
  impressions/position; CTA “Review finding”.

### 4.4 `DecisionQueue`

- Two rows, 64px each, separated by `1px #ffffff10`.
- Row: 28px icon, title 0.95rem (1 line), one-line why 0.8125 muted, chevron.
- Link to the same detail target as the hero.
- After the rows: `See all {pinned.length} waiting ↗` to `${base}/content?view=waiting`.
- No cards, no proof chips, no actions.

### 4.5 `OutputStrip`

- Header: `Went out` + `All posts ↗`.
- Grid desktop: `grid-template-columns: 1.6fr 1fr 1fr; gap: 12px;` height 190px.
- Card 1 (wide): media cover, gradient scrim, lane, title, “See it”.
- Card 2/3: if media, same smaller; if newsletter, paper email card with subject, “To your
  subscribers”, CTA; if article, dark type card with title and first sentence.
- Mobile: two cards stacked or horizontal scroll with 260px cards and snap. Choose two stacked
  to avoid hidden content.
- Only published items. If none, omit the whole strip; do not show an empty panel.

### 4.6 `ActivityList`

- `filter === "all"`: compact rows, 6 max. Each row: source icon, title (1 line), why (1 line),
  day, chevron. No media, no actions, no “Next”.
- `filter !== "all"`: keep the richer `FeedCard` because the filter is the question.
- The activity list header: `Activity` + `See all ↗` to the feed with the filter removed.
- Remove the rating form from the list.

### 4.7 States

| State | Rendering |
| --- | --- |
| No decisions, output exists | Header says “Nothing needs you”; no hero; a quiet line “The next decision appears here.”; output strip follows. |
| No decisions, no output | Empty card: “Nothing is waiting. We’ll put the next decision here.” + `Review SEO recommendations`. |
| CrawlSEO error | One line above the hero: “We couldn’t load search ideas just now.” + `Try again` link. Keep other content. |
| Research not configured | Only on the research filter: “Research isn’t connected for this site yet.” |
| One decision | Hero only; no queue; no “See all”. |
| Many decisions | Hero + 2 queue rows + “See all N waiting”. |
| Long title | Clamp 2 lines; full title in `title` attribute and detail page. |
| Missing media | Text-only hero. |
| Missing analytics | Pulse value `—`, label “not measured”. |

### 4.8 CSS contract

New classes in `workspace-system.css`:

```
.today-header, .today-status
.pulse-bar, .pulse-item, .pulse-value, .pulse-label
.decision-hero, .decision-hero-main, .decision-hero-media
.decision-eyebrow, .decision-title, .decision-why, .decision-proof
.decision-actions
.decision-queue, .decision-row, .decision-row-icon, .decision-row-title, .decision-row-why
.output-strip, .output-card, .output-card-wide, .output-email
.activity-list, .activity-row
```

Remove or leave unused: `.today-pulse`, `.pulse-card`, `.feed-pinned`, `.feed-more`.
Do not remove `.feed-*` because the filtered views still use `FeedCard`.

### 4.9 Tests

- Render `DecisionHero` for newsletter, article, social, SEO, research.
- Assert one `<a class="btn">` in the hero.
- Assert no `input`/`form` rating in Today.
- Assert `pulse` missing renders `—`, not `0`.
- Assert one decision renders no queue.
- Assert four decisions render two rows + “See all 2 waiting”.
- Playwright: 1440 and 390, hero CTA above fold, no horizontal overflow.

### 4.10 Acceptance

- The hero, its reason and its primary CTA are visible at 1440×960 without scrolling.
- The only pale surface is a newsletter email card in the output strip.
- There is no full-width white panel.
- The page has one primary button.
- A reader can name the one action in five seconds.

---

## 5. Window 2 — SEO board

### Route

`/c/:customerId/seo?view=open&kind=&cursor=&focus=<id>&sort=priority`.

- `view`: `open | ready | done | all`.
- `kind`: opportunity type.
- `cursor`: existing cursor pagination.
- `focus`: the selected recommendation id. Default: first row of the page.
- `sort`: `priority | evidence | newest` (default `priority`).

### Data

`listOpportunities(projectId, filters)` returns:

```ts
type OpportunityRow = {
  id: string;
  title: string;
  summary?: string | null;
  status: string;
  type: string | null;
  pageUrl: string | null;
  newPage: boolean | null;
  action: string | null;
  successMeasure: string | null;
  decisionReady: boolean;
  evidenceClass?: "measured" | "estimated" | "technical" | "hypothesis" | null;
  score?: number | null;
  queries?: string[];
  firstDetectedAt?: string | null;
  updatedAt?: string | null;
  evidence?: {
    query: string;
    impressions: number;
    clicks: number;
    position: number | null;
    windowDays: number;
  } | null;
};
```

`OpportunityCounts`: `total`, `ready`, `byStatus`, `byClass`, `byType`.

For the focused row, read `readBrief(projectId, focusId)`.

### Data change (preferred)

Add `evidence` to CrawlSEO's board projection in `lib/opportunities/board.ts`:

- For the page URLs in the matched rows, read the stored Search Console rows for the last 28
  days in one grouped query.
- Group by `pageUrl` and `query`; sum impressions/clicks; compute impression-weighted position.
- Choose the query with the most impressions per page.
- Attach `{ query, impressions, clicks, position, windowDays: 28 }`.
- If no rows, `null`.

This is one read, no external calls, no per-tenant configuration. The platform type is the
contract.

**Fallback if the CrawlSEO change is not shipped first:** the SEO page fetches briefs for the
first 8 visible rows in parallel with `Promise.allSettled`; rows without a brief show
`Measured · N queries` or the evidence-class label. Never fabricate a number.

### 5.1 Header

```
SEO                                    example.test
18 open · 17 ready · 1 delivered       Sort: Priority ⌄     ?
```

- `h1` 1.35rem.
- Domain 0.8125 mono muted.
- Counts 0.8125.
- Sort: a `details` menu with three links; `aria-current` on the selected sort.
- `?` opens the evidence legend in a small popover or `details`.
- No summary card, no large panel.

### 5.2 Filters

- Tabs: `Open 18`, `Ready 17`, `Done 1`, `Everything 70`.
- Kind: `details` menu with counts.
- Tabs are links, not buttons; `aria-current="page"`.
- On mobile, tabs scroll horizontally; the kind menu stays at the right.

### 5.3 Desktop layout

```
<div class="seo-board">
  <div class="seo-list">…rows…</div>
  <aside class="seo-preview">…preview…</aside>
</div>
```

- `grid-template-columns: minmax(0, 1.15fr) minmax(360px, .85fr); gap: 20px; align-items: start;`
- Preview `position: sticky; top: 24px;`.
- At 1024–1199px: `1.25fr .75fr`, preview 320px.
- Below 1024px: one column; preview hidden.

### 5.4 Row anatomy

```
<a class="seo-row" data-priority="now" aria-current={focused ? "page" : undefined}
   href="?view=open&kind=…&focus=…&sort=…">
  <span class="seo-priority">
    <i class="priority-bars" data-priority="now"></i>
    <span>Now</span>
  </span>
  <span class="seo-row-main">
    <span class="seo-row-title">{title}</span>
    <span class="seo-row-evidence">
      ‘{query}’ · {impressions} impressions · {clicks} clicks · #{position}
    </span>
    <span class="seo-row-meta">{pagePath} · {kindLabel}</span>
  </span>
  <span class="seo-row-end">
    <span class="seo-status">{statusLabel}</span>
    <span class="seo-chevron">›</span>
  </span>
</a>
```

- Row height 84px desktop, 92px mobile.
- Focused row: `background: #ffffff06`, `box-shadow: inset 2px 0 var(--cyan)`, `aria-current`.
- Hover: `background: #ffffff04`.
- Title 1.05rem, 1 line ellipsis; full text in `title`.
- Evidence 0.8125 mono, muted; if no evidence: “No measured query” in muted italic.
- Meta 0.75 muted.
- Status 0.75; `New` amber, `Done` green, `Being done` violet.
- No table header. No six-column grid.

### 5.5 Priority derivation

```ts
export function priorityOf(row: OpportunityRow): "now" | "next" | "later" | "unscored" {
  const measured = row.evidenceClass === "measured";
  const technical = row.evidenceClass === "technical";
  const score = row.score ?? null;
  if (measured && row.decisionReady && (score ?? 0) >= 60) return "now";
  if (measured || technical) return "next";
  if (row.evidenceClass === "estimated") return "later";
  return "unscored";
}
```

- `now`: 3 bars filled, cyan.
- `next`: 2 bars, violet.
- `later`: 1 bar, muted.
- `unscored`: hollow bars, dim.
- Label text is always present; the bars are not the only signal.
- The raw score is shown only in the preview/detail as “Score 76 · supporting signal”.

### 5.6 Sort

- `priority`: `now`, `next`, `later`, `unscored`; within, score desc, then `firstDetectedAt` asc.
- `evidence`: measured, technical, estimated, hypothesis; within, score desc.
- `newest`: `firstDetectedAt` desc.
- The server sorts; do not re-sort in the client.
- The sort control preserves `view`, `kind`, `cursor`? Changing sort resets the cursor.

### 5.7 Preview pane

```
<aside class="seo-preview">
  <p class="preview-eyebrow">Now · Missing content · New</p>
  <h2>{title}</h2>
  <a class="preview-page" href={pageUrl}>{pagePath} ↗</a>
  <section class="preview-why">
    <span>Why now</span>
    <p>{rationale, 3 lines}</p>
  </section>
  <div class="preview-proof">
    <div><b>{impressions}</b><span>impressions</span></div>
    <div><b>{clicks}</b><span>clicks</span></div>
    <div><b>#{position}</b><span>position</span></div>
  </div>
  <section class="preview-do">
    <span>Do this</span>
    <p>{action, 4 lines}</p>
  </section>
  <a class="btn" href={`/c/${customerId}/opportunities/${id}`}>Open full recommendation →</a>
  {decisionReady ? <ActionButton label="Send to site editor" … /> : <p class="preview-note">{reason}</p>}
  <details>
    <summary>See all {pageQueryCount} queries</summary>
    <table>…top 8…</table>
  </details>
</aside>
```

- If the focused brief fails: “The detail for this recommendation could not be loaded.” +
  “Retry” link. The list remains.
- If no rows: “Nothing is open. Every recommendation is done or set aside.”
- If no focus and rows exist: focus the first row by default. If the URL has no `focus`, render
  the first row’s preview without changing the URL; selecting a row updates the URL.
- Preview is sticky; it must not exceed the viewport height; internal scroll only for the query
  table.

### 5.8 Mobile

- Header wraps: h1 + counts on one line; sort and `?` below.
- Filters scroll horizontally.
- List rows only. The preview is not rendered.
- Row link goes to `/c/:customerId/opportunities/:id?kind=…&evidence=…`.
- No horizontal scroll. Evidence line wraps to two lines; query truncated to 36ch.
- `?` legend opens a `details` below the filters.

### 5.9 States

| State | Rendering |
| --- | --- |
| No project mapping | “This site isn’t connected to search research yet.” + Settings link. |
| Upstream error | One line + `Try again`; no rows, no zeros. |
| Zero rows | View-specific empty copy. |
| No score | `Unscored`; never `0`/`—` in the priority column. |
| No evidence | “No measured query”; the row still opens. |
| No action | “Action not recorded” in the preview; primary CTA disabled with a one-line reason. |
| Long title | 1 line in the row; full in preview. |
| Many rows | Cursor pagination; 50 per page. |
| Brief failure | Preview error; list remains. |

### 5.10 CSS contract

New classes in `evidence-workspace.css`:

```
.seo-header, .seo-counts, .seo-sort, .seo-legend
.seo-board, .seo-list, .seo-preview
.seo-row, .seo-priority, .priority-bars, .seo-row-main, .seo-row-title,
.seo-row-evidence, .seo-row-meta, .seo-row-end, .seo-status, .seo-chevron
.preview-eyebrow, .preview-page, .preview-why, .preview-proof, .preview-do, .preview-note
```

Remove or leave unused: `.recos`, `.reco-head`, `.reco`, `.reco-score`, `.reco-main`,
`.reco-title`, `.reco-summary`, `.reco-page`, `.reco-kind`, `.reco-evidence`, `.reco-status`,
`.seo-summary`, `.seo-legend dl` (reuse the legend content in a popover).

### 5.11 Tests

- Unit: `priorityOf` for measured/technical/estimated/hypothesis and null score.
- Render: row with evidence; row without evidence; unscored row; focused row `aria-current`.
- Render: preview with brief, preview with brief failure, preview without action.
- Render: sort changes order.
- Playwright: 1440 two-pane, 390 list-only, no horizontal overflow, keyboard focus on rows,
  `?focus` updates the preview.

### 5.12 Acceptance

- Every visible row has a priority label and an evidence line or an honest empty state.
- No six-column table.
- Selecting a row updates the preview without a full reload (server navigation is acceptable).
- Mobile has no horizontal scroll and no preview.
- “Unscored” is never rendered as `0` or `—`.

---

## 6. Window 3 — Recommendation detail

### Route

`/c/:customerId/opportunities/:opportunityId?kind=…&evidence=…`.

### Data

`readBrief(projectId, id)` → `WorkBrief`:

```ts
{
  title, summary, status, pageUrl, newPage,
  queries: string[] | null,
  action, successMeasure, rationale,
  targetPages: string[] | null,
  pageQueries: { query, impressions, clicks, position }[],
  pageQueryCount, pageQueryWindowDays,
  executions: ExecutionRecord[]
}
```

Plus `run = readAction(database, customerId, id)`:

```ts
{ created_at, verdict: "held"|"failed"|"refused"|"adapted"|"done"|…,
  reason, question, status: "verified"|"corrected"|"unresolved"|…, verification }
```

Plus `site = readSiteForPage(...)` and `prompt = renderAgentPrompt(...)`.

### Layout

```
<div class="rec-detail">
  <div class="rec-main">
    <p class="rec-back">← SEO recommendations</p>
    <header class="rec-header">
      <div class="rec-chips">New · Missing content · Measured</div>
      <h1>{title}</h1>
      <a class="rec-page" href={pageUrl}>{path} ↗</a>
    </header>

    <section class="rec-do">…</section>
    <section class="rec-why">…</section>
    <section class="rec-proof">…</section>
    <section class="rec-next">…</section>
    <details class="rec-history">…</details>
    <details class="rec-dev">…</details>
  </div>
  <aside class="rec-rail">…</aside>
</div>
```

- Desktop: `grid-template-columns: minmax(0, 760px) 300px; gap: 24px; justify-content: center;`
- Rail sticky at `top: 24px`.
- Mobile: one column; rail becomes a fixed bottom bar; add `padding-bottom: 88px` to the page.

### 6.1 Header

- Back link 0.8125 muted.
- Chips: status, kind, evidence. Max three.
- `h1` 1.35rem, max 3 lines.
- Page link: path, 0.8125 mono, `↗`.
- No summary paragraph here; the summary goes in `Why`.

### 6.2 `Do this` card

- Dark card with a 2px cyan spine, or a paper note. Choose dark card with a paper inner note
  only if the action is long. Default: dark.
- Eyebrow: `Do this`.
- Action text: 1.05rem, max 4 lines; full text in a `Read the full change` disclosure if longer.
- Primary CTA: `Send to site editor` (or `Review site conversation` when a run is held).
- Secondary: `Copy instructions` (opens the dev disclosure and copies).
- If not sendable: one line: “This isn’t ready to send: the change or the success measure is
  missing.” + `Open the SEO board`.
- If the site is not hosted: “This site is managed elsewhere. Copy the instructions for your
  editor.” + copy CTA.
- If the site is not ready: “This action is available when the site is online.”
- If `run.verdict === "held"`: show `run.question` in a small note with `Answer in site
  conversation`.

### 6.3 `Why` card

Three rows, each with a label and one sentence:

```
What we saw      390 searches/mo · position #29
What it means    Wikipedia sits nine places above this page.
What we’ll see   Position moves into the top 20.
```

- `What we saw`: the strongest page query metric or the rationale’s first number.
- `What it means`: `brief.rationale`, clamped to 2 lines; full text in a `Read the full
  rationale` disclosure.
- `What we’ll see`: `brief.successMeasure`, max 2 lines.
- If a field is missing: “Not recorded” in muted; do not invent.
- No long paragraph.

### 6.4 `Proof` card

- Three stats: impressions, clicks, average position. Values 1.35rem mono; labels 0.6875.
- Window label: “Google Search Console · last 28 days”.
- `See all N queries` disclosure with a table (max 8, scroll). Columns: query, impressions,
  clicks, CTR, position.
- If no queries: “No measured query for this page yet.” + evidence-class explanation.
- The table is closed by default.

### 6.5 `What happens next`

A 3-step line, not prose:

```
Check → Send → Verify
We check the change against the page. Your site editor gets one instruction. We check the live page after it goes out.
```

- Three steps with 1-line descriptions, 3 columns desktop, stacked mobile.
- No caveat paragraph; the caveat is one line under the steps: “If the check can’t verify it,
  nothing is sent.”

### 6.6 `Previous attempts` disclosure

- Summary: `Previous attempts (2)`.
- Rows: date, executor, result, note (2 lines), link to page/PR.
- If none, omit the disclosure.

### 6.7 `Instructions for a developer` disclosure

- Summary: `Instructions for a developer`.
- Contains `CopyPrompt` with the generated prompt.
- The copy button is inside the disclosure; it is not a main section.
- The prompt is for external editors; it is not the primary action.

### 6.8 Rail

- Status: `New`, `Ready`, `Done`.
- Latest check: one line (held/failed/refused/verified).
- Primary CTA (same as Do this).
- Quiet: `Review site conversation`.
- Quiet: `Was this useful? Relevant / Not for us` (existing rating action if available).
- If no run: show “Not checked yet.”
- The rail is the only place with a second primary-looking control; the Do this card’s CTA and
  the rail CTA are the same action. On desktop, the rail is sticky; on mobile, it is the bottom
  bar and the Do this card’s CTA is hidden to avoid two primary buttons? No: the Do this card
  is the primary in the flow; the bottom bar is a duplicate for reach. Hide the Do this CTA on
  mobile and keep the bottom bar; or keep both? The rule is one primary action, not one button.
  Two buttons for the same action are acceptable if one is a sticky affordance. On mobile,
  show the bottom bar only; the Do this card’s CTA becomes a quiet link to the same action? To
  avoid duplication, hide the Do this CTA on mobile and keep the bottom bar.
- The rating is in the rail desktop, footer mobile.

### 6.9 States

| State | Rendering |
| --- | --- |
| Brief load error | Error card + back; no sections. |
| No action | Do this card says what is missing; primary disabled; copy still available. |
| No success measure | Same. |
| No rationale | Why card shows recorded facts only; no invented why. |
| No queries | Proof card says “No measured query”; evidence-class explanation. |
| Site not hosted | Copy-first state. |
| Site not ready | Disabled send + one line. |
| Run held | Question + answer link. |
| Run failed/refused | One status line; history disclosure. |
| Run verified/corrected | “Checked after it went live” + link. |
| Long action/rationale | Clamp + “Read the full…” disclosure. |
| Unauthorized | Existing redirect. |

### 6.10 CSS contract

New classes in `evidence-workspace.css`:

```
.rec-detail, .rec-main, .rec-rail, .rec-back, .rec-header, .rec-chips, .rec-page
.rec-do, .rec-why, .rec-proof, .rec-next, .rec-history, .rec-dev
.rec-why-row, .rec-proof-stats, .rec-proof-stat, .rec-steps, .rec-step
.rec-rail-status, .rec-rail-actions
```

Remove or leave unused: `.opportunity-detail`, `.opportunity-main`, `.opportunity-header`,
`.opportunity-kicker`, `.opportunity-summary`, `.opportunity-panel`, `.opportunity-evidence`,
`.opportunity-rationale`, `.opportunity-change`, `.opportunity-success`, `.opportunity-aside`,
`.opportunity-decision`, `.opportunity-run-status`, `.opportunity-actions`,
`.opportunity-caveat`, `.opportunity-outcome`, `.opportunity-target-details`,
`.opportunity-targets`, `.executions`, `.do-it`.

### 6.11 Tests

- Render: action, success, rationale, queries, executions present.
- Render: missing action/success, missing rationale, no queries.
- Render: run held/failed/refused/verified.
- Render: site not hosted, site not ready.
- Assert one primary `<button>`/link in the desktop rail and one in the mobile bar.
- Assert query table is inside a closed `<details>`.
- Playwright: 1440 and 390, title/action/CTA above fold, no paragraph > 3 lines above the first
  disclosure, bottom bar visible on mobile.

### 6.12 Acceptance

- The first screen answers what/why/next.
- The query table is closed.
- The page has one primary action.
- No section repeats another.
- Technical detail is one disclosure away.

---

## 7. Shared empty/error states

- Missing CrawlSEO mapping: a compact card with “Search research isn’t connected for this
  site.” + `Open settings`.
- Upstream failure: one line, “We couldn’t load this just now.” + `Try again`; no zeros.
- Unauthorized: existing redirect; no change.
- No rows: view-specific copy; no empty table header.
- Zero metrics: `—` with “not measured”; never `0` unless the source recorded zero.
- Long content: clamp with a disclosure; never truncate without a way to read it.

---

## 8. Data changes

### 8.1 `OpportunityRow.evidence`

Add to `apps/web/src/lib/crawlseo.ts`:

```ts
export type OpportunityEvidence = {
  query: string;
  impressions: number;
  clicks: number;
  position: number | null;
  windowDays: number;
};

export type OpportunityRow = {
  // existing fields…
  evidence?: OpportunityEvidence | null;
};
```

CrawlSEO `lib/opportunities/board.ts`:

- Extend `Board` row projection with `evidence`.
- Read the stored Search Console rows for the matched page URLs in one grouped query for the
  last 28 days.
- Group by page URL and query; sum impressions/clicks; impression-weighted position.
- Pick the highest-impressions query per page.
- Return `null` when no rows.
- Do not call Google; do not add a per-tenant setting.

### 8.2 No other contract changes

- The detail page uses the existing `WorkBrief` and `readAction`.
- Today uses the existing `FeedEntry`, `Item`, `OpportunityCounts` and `pulse`.
- Analytics is unchanged.

---

## 9. File-by-file change list

### New

- `apps/web/src/components/decision-hero.tsx`
- `apps/web/src/components/decision-queue.tsx`
- `apps/web/src/components/pulse-bar.tsx`
- `apps/web/src/components/priority-badge.tsx`
- `apps/web/src/components/evidence-line.tsx`
- `apps/web/src/components/proof-stats.tsx`
- `apps/web/src/components/section-disclosure.tsx`
- `apps/web/src/components/seo-board.tsx` (list + row)
- `apps/web/src/components/seo-preview.tsx`
- `apps/web/src/components/rec-detail.tsx` (optional; page-local is fine)

### Modify

- `apps/web/src/components/feed.tsx` — remove `.feed-pinned` block; use hero/queue/output/
  activity; move rating off Today.
- `apps/web/src/app/c/[customerId]/site/[siteId]/page.tsx` — pass the exact hero/queue/output
  slices; keep pulse/board.
- `apps/web/src/app/c/[customerId]/seo/page.tsx` — two-pane board, focus, sort, preview.
- `apps/web/src/app/c/[customerId]/opportunities/[opportunityId]/page.tsx` — four cards +
  disclosures + rail.
- `apps/web/src/app/c/[customerId]/seo/evidence-workspace.css` — new SEO/detail styles; remove
  old table/panel styles.
- `apps/web/src/app/workspace-system.css` — Today hero/queue/pulse/output/activity styles.
- `apps/web/src/lib/crawlseo.ts` — `OpportunityEvidence`, `OpportunityRow.evidence`.
- CrawlSEO `lib/opportunities/board.ts` — evidence summary (if preferred path).

### Remove / stop using

- `.feed-pinned` white panel.
- `.today-pulse` four-card grid.
- `.recos` six-column table.
- `.seo-summary` count card.
- `.opportunity-*` panel stack.
- `.opportunity-outcome`, `.executions`, `.do-it` as main sections (replaced by disclosures).
- The rating form in Today.

### Keep

- The shared rail, business/site chooser, mobile Sections menu.
- Analytics page and its charts.
- Posts page and its media/newsletter cards.
- Settings, editor, auth wrappers.
- `FeedCard` for filtered views (research, numbers, messages, published) but not for Today’s
  `all` view.

---

## 10. Implementation order

1. **Primitives** (0.5 day): hero, queue, pulse, priority, evidence, proof, disclosure.
2. **Today** (1 day): replace the white panel; cap the queue; compact activity; move rating.
3. **SEO data** (0.5 day): `evidence` on the board; fallback if blocked.
4. **SEO board** (1.5 days): two-pane, focus, sort, mobile list.
5. **Detail** (1 day): four cards, rail, disclosures, copy.
6. **Responsive/accessibility** (0.5 day): 390/768/1024/1440, keyboard, focus return, reduced
   motion.
7. **Verification** (0.5 day): tests, Playwright, live check.

Do not start the SEO board before the evidence contract is decided; a board without evidence
recreates the current problem.

---

## 11. Test matrix

### Unit

- `priorityOf`: measured+ready+score>=60 → now; measured no score → next; technical → next;
  estimated → later; hypothesis → unscored; null class → unscored.
- `formatEvidence`: impressions/clicks/position; missing position → “position not recorded”.
- `sendability`: action+success+page+status; missing action; missing success; no site.
- `copy`: hero label per kind; detail labels.

### Render

- Today: newsletter hero; article hero; social hero with media; SEO hero; research hero.
- Today: no decisions; one decision; four decisions; CrawlSEO error; missing analytics.
- SEO: row with evidence; row without evidence; unscored row; focused row; preview with brief;
  preview failure; sort order.
- Detail: full brief; missing action; missing success; missing rationale; no queries; run held;
  run failed; run refused; run verified; site not hosted; site not ready.

### E2E / Playwright

- 1440 and 390 for Today, SEO, detail.
- Hero CTA above fold at 1440×960.
- One primary button per view.
- No horizontal overflow (`documentElement.scrollWidth <= innerWidth`).
- SEO mobile has no preview and no table.
- Detail query table is inside a closed `<details>`.
- Keyboard: tab to hero CTA, SEO row, preview CTA, detail rail; Escape closes any popover.
- Focus returns to the trigger after a popover.
- Axe: headings, landmarks, contrast, button names.

### Visual

- Screenshots with fixtures: newsletter hero, social hero, SEO row with evidence, SEO preview,
  detail full, detail held, detail missing action.
- Compare against the acceptance list, not against the old design.

---

## 12. Copy deck

### Today

- Header: `Today`
- Status: `3 things need you · 16 updates` / `Nothing needs you · 16 updates`
- Hero labels: `Open in HubSpot`, `Review article`, `Review post`, `Review change`,
  `Review finding`, `See the numbers`, `See what went out`, `Read the message`
- Queue: `See all {n} waiting ↗`
- Output: `Went out`, `All posts ↗`
- Activity: `Activity`, `See all ↗`
- Empty: `Nothing is waiting. We’ll put the next decision here.`
- Error: `We couldn’t load search ideas just now.`

### SEO

- Header: `SEO`, `{n} open · {n} ready · {n} delivered`, `Sort: Priority`
- Sort options: `Priority`, `Evidence`, `Newest`
- Priority: `Now`, `Next`, `Later`, `Unscored`
- Evidence: `‘{query}’ · {impressions} impressions · {clicks} clicks · #{position}`
- No evidence: `No measured query`
- Preview: `Why now`, `Do this`, `Open full recommendation`, `Send to site editor`,
  `See all {n} queries`
- Empty: `Nothing is open. Every recommendation is done or set aside.`
- Legend: `How we know` with `Measured`, `Checked`, `Estimated`, `Unconfirmed`.

### Detail

- Back: `← SEO recommendations`
- Cards: `Do this`, `Why`, `Proof`, `What happens next`
- Why rows: `What we saw`, `What it means`, `What we’ll see`
- Actions: `Send to site editor`, `Copy instructions`, `Review site conversation`
- Disclosures: `See all {n} queries`, `Previous attempts ({n})`,
  `Instructions for a developer`
- Rating: `Was this useful?`, `Relevant`, `Not for us`
- Missing: `Not recorded`, `This isn’t ready to send: the change or the success measure is
  missing.`
- Held: `Waiting on you.` + `Answer in site conversation`
- Failed: `The check didn’t finish. Nothing was sent.`
- Refused: `Not sent. {reason}`
- Verified: `Checked after it went live.`

---

## 13. Acceptance criteria

1. A first-time reader can name the one action on Today in five seconds.
2. Every window has exactly one primary action.
3. No card has more than three text blocks.
4. No pale panel is larger than one third of the viewport.
5. Every number has a source and a window.
6. No recommendation shows a priority without evidence; `Unscored` is explicit.
7. The SEO board is readable at 390px without horizontal scrolling.
8. The detail page answers what/why/next on the first screen.
9. All technical detail is one disclosure away, not gone.
10. The interface still works with missing data, failed reads and zero rows.
11. The 1440 and 390 layouts have no page or main overflow.
12. The live build is verified with the real CrawlSEO project if a signed-in session is
    available.

---

## 14. Anti-goals

- No giant white card.
- No six-column table on mobile.
- No “No score” column.
- No wall of rationale above the action.
- No second primary button.
- No raw system labels in the main flow.
- No animation that delays the decision.
- No invented metrics, scores or impact promises.
- No per-tenant flag, env var or credential.

# Studio: the recipe

The design is finished. Your job is to fill its slots for this business, in its language,
without changing the layout. Keep every section, its order, `_type`, `_version` and `_key`.
Change only text, links and media.

Studio is dark, technical and exact: cyan and violet on near-black, mono labels in small
capitals, a pill navigation with a small character in it, and one signature effect — a reel
of the owner's real work, scrolling in the hero. It is for studios, agencies, freelancers and
consultancies that build and run websites, SEO or software. The restraint is the design: keep
the type sizes as they are, write fewer words, and let the reel and the numbers do the work.

## Voice

Calm, exact, a little technical, never cold. Short declarative sentences, concrete nouns
(rank, page, crawl, position, click, CMS, week) instead of adjectives ("amazing",
"cutting-edge", "passionate"). Say what the business does and what a client gets. Never
exclamation marks, never "we are passionate about". Headlines are 3 to 7 words, sentence case
with a full stop where the source site uses one. Labels are 1 to 4 words in uppercase. One
idea per sentence.

## The fixed chrome (not editable)

- The header name is the theme's **wordmark** field: the site's own name for the header, with
  the last dot-segment set small and the part in `*asterisks*` bold (`weare*headless*.com`).
  Empty means the site title. Set it to the owner's brand; the mark beside it and the little
  character that walks in the pill are the design's own — leave them.
- Section numbers ("01 /", "02 /") are fields (`number`); keep them in order.
- The engine method page's **fourteen detectors**, the **thresholds**, the **scoring model**
  and the **worked example** are constants in the design (`constants.ts`), because they
  mirror the engine code and must change in the same commit as it. Do not rewrite them; edit
  only the prose around them (headings, ledes, footnotes, the ceilings list, the roadmap).
- The reel's eight example sites are the studio's own portfolio, bundled with the design.
  Replace them with the owner's work (see below).

## Home page, slot by slot

1. **Hero + reel** (`studio_hero`). The first five seconds: one status line, a three-line
   headline (lines 2 and 3 take the accent colour), one paragraph, two actions, and the reel.
   - `eyebrow`: a fact, uppercase, 3 to 8 words ("HEADLESS DEVELOPMENT · NEXT.JS & ASTRO").
   - `title_a` / `title_b` / `title_c`: the claim across three lines, 1 to 4 words each
     ("Keep your CMS.", "Replace the", "frontend.").
   - `lede`: one or two sentences: who they are, what they make, for whom. 20 to 40 words.
   - `cta` → `/#contact`; `cta2` → a section on the page (`/#offers`).
   - The reel labels stay as written; `reel_slides` is the owner's work, one row per site:
     `name`, `note` (2 to 5 words), `domain`, `url`. Leave `key` empty when you supply your
     own `poster` (an image) and `film` (a recording URL); the bundled examples fill in when
     both are empty. Never invent work.
2. **Marquee strip** (`studio_strip`): the disciplines, 3 to 10 phrases of 1 to 4 words in
   uppercase ("HEADLESS DEVELOPMENT", "CORE WEB VITALS"). Only real ones.
3. **Services** (`studio_services`): the capabilities as cards. Write `number` ("01"),
   `eyebrow` ("WHAT WE DO"), a two-line headline, one sentence, and 1 to 6 cards. Each card:
   `n`, `icon` (choose the shape that fits), `tag` (uppercase), `title` (a line break is
   allowed), `body` (one or two sentences), `chips` (up to four, one per line).
4. **Migrations** (`studio_migration`): three lanes on a lighter band. Each lane: `icon`,
   `tag` (uppercase), `title`, `body`, `keeps` (one per line). Then `compare_before` /
   `compare_after` and up to eight `compare_rows` (`label`, `before`, `after`), and the `note`
   about price. If the business does not migrate sites, rewrite the section to what it does.
5. **The engine** (`studio_engine`): four visible `steps` along a rail (icon, title, body),
   a `source` line, the `method_title` / `method_note` and `method_steps`, then the approval
   queue: `queue_*` fields for the copy, one proposal (`queue_proposal`, `queue_why`,
   `queue_evidence` one per line, the buttons and the two outcomes) and the three
   `queue_pipeline` words. It is an interactive example; say so in `queue_note`.
6. **Live proof** (`studio_live`): percentage-only numbers, fetched from `endpoint`. Write
   `eyebrow`, the two headline lines, `lede`, `note`, and the `label_*` fields. If the
   endpoint returns nothing, the section shows only its heading — that is honest, keep it.
   A business that does not run sites should drop this section rather than invent numbers.
7. **The offer** (`studio_offers`): the entry programme first (`programme_*`, with
   `programme_facts` and the `programme_slash_label` / `programme_slash_value` comparison),
   then the growth tiers (`items`), the operated card (`full_*`), the content add-ons
   (`addons_*`, `addon_rows`) and the maintenance line (`care_*`). **Prices are the owner's,
   written as they write them** ("$39", "per month, billed yearly"). Never invent a price.
8. **Process** (`studio_process`): 2 to 5 steps, each a `title` of 2 to 4 words and one or two
   sentences, and the `invoice` line. Use the owner's own process.
9. **Contact** (`studio_contact`): the closing card. `email` is both the button text and its
   link (a `mailto:` with `subject`); `note` is the place and the languages. Fill only what
   the owner gave.

## The method page (`/engine`)

This page exists to be checked, not to persuade: it prints the detector rules, the thresholds,
the arithmetic and the honest gaps. It is the studio's own page; a customer site that does not
run this engine should not have it.

- `studio_engine_hero` is the page's `<h1>` and its contents rail. The `sections` rows must
  name the anchor ids of the sections below (`chain`, `evidence`, `detectors`, `score`,
  `worked`, `honest`, `roadmap`) so the rail highlights what you are reading.
- `studio_engine_chain`, `studio_engine_evidence`, `studio_engine_detectors`,
  `studio_engine_score`, `studio_engine_worked`, `studio_engine_honest`,
  `studio_engine_roadmap` are the sections, in that order. Edit the prose; the detector rows,
  the thresholds and the worked example are constants.
- `studio_engine_cta` closes the page.
- The scoring lab is interactive: the sliders run the same function the page describes.

## Photos

Dark, quiet and specific: a lit surface, a workspace at night, a texture of the craft. The
reel posters are the work itself, so they are the one place a bright, busy image belongs. One
subject, lots of negative space, no faces, no readable text.

## Never

- Never invent prices, clients, awards, reviews, testimonials, press, addresses, phone numbers
  or emails.
- Never add a testimonials section or client logos: they would be fake reviews.
- Never change the detector table, the thresholds, the scoring model or the worked example.
- Never make the headlines bigger, add a third font, or centre long paragraphs.
- Never write paragraphs longer than three sentences, and never fill a section just because it
  is empty: one honest line beats three invented ones.
- Never change a section's `_type`, `_version`, `_key`, order or the anchor ids the rail and
  the menus link to.

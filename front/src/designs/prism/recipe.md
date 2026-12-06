# Prism: the recipe

The design is finished. Your job is to fill its slots for this business, in its language,
without changing the layout. Keep every section, its order, `_type`, `_version` and `_key`.
Change only text, links and photos.

Prism is dark, luminous and precise: an ink base lit by one living gradient, glass panels
with hairline borders, a grotesk for words and a mono for labels. It is for studios,
agencies, software and AI products, freelancers, consultants, coaches, photographers and
producers. The restraint is the design: keep the type sizes as they are, put fewer words on
the page, and let the light and the hairlines do the work.

## Voice

Calm, exact, a little technical, never cold. Write like a senior designer explaining a
decision: short declarative sentences, concrete nouns (brand, flow, type, prototype, week,
call) instead of adjectives ("amazing", "cutting-edge", "passionate"). Say what the business
does and what a client gets. Never exclamation marks, never "we are passionate about".
Headlines are 3 to 7 words, sentence case, no full stop. Labels and meta are 1 to 4 words in
lowercase or Title Case, never a sentence. One idea per sentence, one sentence per line of
copy.

## Palettes (set them on the theme entry; pick the one that fits, never invent colours)

Prism has its own tones built from the room's background and surface; a palette sets the
light that moves through the field and the buttons.

- **Ultraviolet** (default, most studios, agencies, creators): leave every colour empty.
  The field runs violet, cyan and magenta.
- **Argon** (software, AI, data, engineering): `brand_color` #8fa2ff, `accent_color` #7ce8d4,
  `background_color` #05070b, `surface_color` #0d1119, `text_color` #e9eef8. Cooler, more
  instrument-like; use for products that ship code.
- **Ember** (music, photography, film, nightlife): `brand_color` #ff8a4c, `accent_color`
  #ff4f9a, `background_color` #08060a, `surface_color` #141017, `text_color` #f4ecea.
  Warm light on black, for work that is seen or heard rather than read.
- **Quartz** (consultants, coaches, B2B): `brand_color` #c9b8ff, `accent_color` #9ae7ff,
  `background_color` #07070c, `surface_color` #101018, `text_color` #f1eef8. The quietest:
  almost monochrome, the light only at the edges.

`brand_text_color` stays empty in every palette: light buttons use the background as their
text, which is what keeps the contrast at AA.

## Home page, slot by slot

1. **Hero** (`prism_hero`). The first five seconds: one field of moving light, one headline,
   one sentence, two buttons, up to four tags.
   - Eyebrow: a fact about availability or the season, 2 to 5 words ("Booking projects for spring", "A few slots open this season" — only if true of them). Never "Welcome".
   - Headline: what they do, as a claim, 3 to 7 words ("We design and build what comes
     next", "Interfaces that feel inevitable"). No client names.
   - Text: one or two sentences: who they are, what they make, for whom. 20 to 35 words.
   - Button: the main action ("Start a project") → /contact (or the booking link).
     Second link: a section on this page ("How we work") → /#process.
   - Tags: what they actually do, 1 to 3 words each, no duplicates ("Brand identity",
     "Product design", "Websites", "Motion").
   - Photo: optional. Only a dark, abstract or architectural image with no faces and no text
     (`dark abstract glass light`, `studio interior night`, `equipment close-up dark`). The
     light field plays over it at 42% opacity; a bright photo will look washed out.
2. **Tool ribbon** (`prism_marquee`): the tools or disciplines they named, 5 to 10 items of 1
   to 3 words. Only real ones ("Figma", "After Effects", "TypeScript", "Sound design").
   Label: "Tools" or "Disciplines". If they named none, use the services in short form.
3. **Services** (`prism_services`): comes from the Products & services collection; write the
   eyebrow ("Services"), a headline of 3 to 6 words ("Ways to work with us"), one
   sentence about scope and price and the card link text ("Details"). Keep limit 4.
4. **Studio** (`prism_about`): who they are. Headline 3 to 6 words ("A small team, on
   purpose", or a true description of the team's size in the owner's words). Body: two short paragraphs (blank line
   between): what the team is, then how they work with clients. Stats: 2 to 4 facts that are
   true and countable (people in the studio, hours to a first reply, weeks for a project,
   years running) with a 2 to 5 word label each, every value only as the owner gave it.
   Never invent awards, clients or revenue.
   Photo: the workspace, a desk, a detail of the craft, never a stock portrait as "the team".
5. **Process** (`prism_process`): 3 to 5 steps. On large screens the section holds still and
   the steps advance along a glowing line, so each step needs a short title (2 to 4 words),
   one or two sentences and a meta of 1 to 4 words (a week, a phase, a deliverable).
   Use the owner's own process; if they did not give one, use discover, define, design and
   build, launch, which is honest for most studios.
6. **Work & insights** (`prism_work`): the Blog collection, hidden while it is empty. Write
   the eyebrow and a short headline ("Recent work", "Selected work", "Notes"). Keep limit 3.
7. **Questions** (`prism_questions`): the Questions collection. Eyebrow "Good to know",
   headline "Questions, answered", one sentence with the reply time if the owner gave one.
8. **Contact** (`prism_contact`): the closing glass panel. Headline is an invitation, 3 to 6
   words ("Tell us what you are building"). Text: one or two sentences on what happens after
   they write. Button: "Book a call" (or "Start a project") → their booking link, or a
   mailto: with a subject line. Fill email, phone, address and hours ONLY with what the owner
   gave; an empty field disappears. Address and hours may use a line break for two lines. The
   contact form is on: write `form_heading`, `form_button_label` and `form_success` in the
   owner's language, and leave `form_enabled` true.

## Contact page

`prism_page_hero`: eyebrow "Contact", a headline of 3 to 6 words ("Let's build something
precise"), one sentence on timing and budget. Then `prism_contact` (same rules, adapted) and
`prism_questions`. If the owner gave a booking link, the button on both pages goes there.

## Products (services) and questions

- A product is a service or offer here: title 2 to 4 words ("Brand identity", "Design
  sprint"), summary one sentence about what the client gets, price as the owner writes it
  ("From $8,000" and "$6,000 a month" show the format; the figure is theirs). Body: two
  short paragraphs, what it includes and what they leave with.
- `buy_url` only when the owner gave a payment or booking link; otherwise the button says
  "Ask about this" and goes to the contact page.
- Badge only "New", "Popular" or "Last slot" when they said so.
- Questions: 3 to 5 from the owner's words, each an answer of two or three sentences. Cover
  process, timelines, pricing approach and tools if they did not say otherwise.
- The sample services and questions are placeholders: keep them if the owner named nothing,
  and tell them to replace them in Content.

## Photos

Dark, quiet and specific: an object on black, a lit surface, glass or metal, a workspace at
night, a texture of the craft (a lens, a keyboard, a mixing desk, a printed sheet). One
subject, lots of negative space, no faces, no readable text, no bright skies. Search like
`dark abstract glass light`, `studio desk night`, `equipment close up dark`, `material
texture black`. Products can have a photo but do not need one; a service card without a
photo stays a glass card and looks intentional.

## Never

- Never invent prices, clients, awards, reviews, testimonials, press, addresses, phone
  numbers or emails.
- Never add a testimonials section or client logos: they would be fake reviews.
- Never make the headlines bigger, add a third font, or centre long paragraphs: the layout
  depends on the current sizes and left alignment.
- Never write paragraphs longer than three sentences, and never fill a section just because
  it is empty: one honest line beats three invented ones.
- Never use a bright or busy photo behind the hero; the light field needs the dark.
- Never change a section's `_type`, `_version`, `_key`, order or anchor ids that links use.

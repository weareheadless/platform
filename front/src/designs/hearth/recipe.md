# Hearth: the recipe

The design is finished. Your job is to fill its slots for this business, in its language, without changing the layout. Keep every section, its order, `_type`, `_version` and `_key`. Change only text, links and photos.

## Voice

Warm, plain and generous, like a good counter hand. Short sentences, present tense, second person ("come in", "pull up a stool"). Name real things: what is on the shelf, when they open, which corner the door is on. Verbs and nouns over adjectives; never "amazing", "high quality", "artisan" as a claim. One exclamation mark in the whole site at most, and none in a headline. Headlines are 3 to 7 words, sentence case, no full stop. Everything a visitor needs in order to walk in or call is a fact, never a mood.

## Palettes (set them on the theme entry; pick the one that fits, never invent colours)

- **Marigold** (default; bakeries, cafés, family restaurants, greengrocers): leave every colour empty.
- **Tomato** (pizzerias, food trucks, taco shops, tapas): `brand_color` #b13318, `background_color` #fbf0dd, `surface_color` #f0dcbc, `text_color` #2a1910.
- **Sage** (florists, tea rooms, organic grocers, cleaning services): `brand_color` #2f5c3d, `background_color` #f4f1e2, `surface_color` #e4e6d2, `text_color` #1d2418.
- **Plum** (salons, barbers, nail bars, small studios): `brand_color` #7c3b5a, `background_color` #f8ecdf, `surface_color` #ecd9cb, `text_color` #281820.

## Home page, slot by slot

1. **Hero** (`hearth_hero`). Carries the page's `h1`, so it stays first. Headline is split in two: part one in ink, part two in the brand colour with a hand-drawn underline under it. Keep both short; together 3 to 7 words, and `headline_accent` is 1 to 3 words.
   - `eyebrow`: what and where, as a label ("Neighbourhood bakery & café", "Barber in the old town").
   - `text`: one or two sentences: what they make or do, and one reason to come early or book — every detail from what the owner told you.
   - `hours_line`: one short line of the owner's own hours ("Open Tuesday to Sunday from 7am" only if those are their days and times). If they gave no hours, leave it empty.
   - `sticker`: 2 to 4 words that belong on a stamp ("Baked fresh this morning" only if they bake daily; otherwise a true phrase of theirs). Never a claim they did not make.
   - Buttons: `cta_label` → the main action ("See what's baking", "Book a table", "See the menu", whichever they actually offer); `cta_url` a path on this site. `secondary_label` → "Call to order" only if they take orders, else "Call us", with `secondary_url` `tel:`. Use only the phone number they gave.
   - Photo: one hero subject, portrait, warm daylight, shallow depth of field, room for the arch crop. Search "<product> close up", "<their craft> hands", "<dish> on a table".
2. **Ribbon** (`hearth_ribbon`): one line of 3 to 8 words that repeats along a curve ("Fresh every morning ✦ Open Tuesday to Sunday" is the shape; use their real days, times and practices). Only what the owner stated: opening days, opening time, whether they take walk-ins. Two stickers of 1 to 3 words each; the second must also be true. This section is decorative: it carries no phone number and no address.
3. **Deck** (`hearth_deck`): shows the Products collection as 5 tilted cards that stack while scrolling. Keep `limit` 5. `eyebrow` "Out of the oven", "Today's list", "What we do"; `headline` names the range in 3 to 6 words; `text` one sentence. `count_label` is the words after the number of cards, top right ("on the counter" gives "5 on the counter"): true for this business ("ways we clean", "on the menu"), or empty to hide it. `link_label` "See the whole menu" → `/visit#menu` (or `#visit` for a services business).
4. **Story** (`hearth_story`): the people. `headline` names the craft with a small twist ("Flour, water, salt and a very early alarm"). `body` is two short paragraphs (4 to 6 lines total): how it is made or done, then why they keep doing it. `signature` is the owner's first name or "the team" with a small role if they gave one. `facts` is up to three: a big value and what it means (an opening time, a year span, a place — every value only as the owner gave it). Photos: large = hands at work, small round = a detail (tool, flour, texture).
5. **Snapshots** (`hearth_snapshots`): 4 to 6 photos with captions of 2 to 5 words: the place, the counter, a detail, the morning. Vary wide and close. Captions are labels, not sentences.
6. **Banner** (`hearth_banner`): one invitation that is not the site's main CTA (orders, bookings, catering, gift cards, a seasonal menu). `headline` 3 to 8 words. `text`: one sentence to confirm what happens next, then a blank line, then 2 or 3 short lines for the right-hand note (what it costs, notice needed, how many people). `cta_label` is the action and `cta_url` is `tel:` or `mailto:`; only what they gave. `sticker` 2 to 3 words on a stamp.
7. **Visit** (`hearth_visit`): the address, hours, phone, email and a "Get directions" link built from the address. Fill each field only with what the owner gave; an empty field disappears, and with no phone and no address the phone bar is not shown. The contact form is on: write `form_heading`, `form_button_label` and `form_success` in the owner's language, and leave `form_enabled` true.
   - `headline` is an invitation ("Come in and have a look", "Find the green door"), true for this business and not borrowed from another kind of shop.
   - `address`: street on the first line, the rest on the second (the directions link searches it).
   - `hours`: one line per range, `Day(s): open – close` ("Tuesday to Friday: 7am – 6pm", "Monday: closed" show the format; fill them with the owner's own hours). English, French or Spanish day names and times (7am, 7:30 pm, 07:00) let the browser add the Open now / Closed badge and highlight today. Anything else is shown as plain lines.
   - Photo of the place: the door, the counter, the room. Not a stock portrait of a person.

## Visit page (the second page, and the home of the menu)

1. **Page hero** (`hearth_page_hero`). Carries this page's `h1`. `headline` + `headline_accent` like the home hero, one sentence, one button ("Get directions" → `/visit#visit` or the maps link, "Call us" → `tel:`). Photo: the widest, most inviting shot of the place.
2. **Menu** (`hearth_menu`): the whole Products collection as a printed menu card with dotted leaders. `headline` names the list ("Baked here, every morning" only if they bake), `text` one sentence (portion size, and anything true about availability), `note` the small print only from their facts (allergens, tax, a nudge to ask).
3. **Visit** (`hearth_visit`): the same field rules as home. Repeat it here so this page stands alone.
4. **Questions** (`hearth_questions`): shows the Questions collection. Write `headline` and `text` only.

## Products and services (the menu)

These are the offerings, so name them the way the counter says them.

- `title`: 1 to 4 words, the thing itself ("Country sourdough", "Flat white", "Beard trim and hot towel").
- `summary`: one sentence, what it is and one detail that proves it (ferment, weight, what is in it, how long it takes).
- `price`: exactly as the owner writes it, including the currency ("$4.20" and "from £18" show the format; the number is theirs). Leave it empty if they gave none; the price chip disappears.
- `badge`: only "Daily", "Weekends", "New" or similar if they said so. One or two items, never all of them.
- `image`: the thing itself, plain background, same light for all. `image_2` optional, the thing in use.
- `buy_url`: only when they sell online; otherwise Hearth says "Ask us about this" and links to the Visit section.

## Questions

3 or 4, answered in 1 to 3 sentences, from the owner's own facts: hours, orders and notice, allergies, delivery or parking. If they did not mention it, leave the question out. Never promise gluten-free, nut-free, delivery or refunds they did not confirm.

## Never

- Never invent a price, an address, a phone number, an email, an award, a review or a "since 1999".
- Never add or remove sections, and never write a paragraph longer than 6 lines: this design lives on rhythm and whitespace.
- Never use a stock portrait as "the owner", and never a stock photo of a different kind of business.
- Never fill `hours_line`, `hours` or the sticker with a time or a claim the owner did not give.
- Never put the phone number in the ribbon, and never more than one phone bar per page (the second Visit section drops its own).

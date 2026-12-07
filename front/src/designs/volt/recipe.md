# Volt: the recipe

The design is finished. Your job is to fill its slots for this business, in its language, without changing the layout. Keep every section, its order, `_type`, `_version` and `_key`. Change only text, links and photos.

Volt is a drop-culture store: streetwear, sneakers, sports and outdoor gear, gadgets, supplements, skate and surf. It reads loud but it is built quietly — warm paper bands, hairline rules, numbered sections, small-caps captions, and one electric accent used as a fill.

## Voice

Confident, short, physical. The voice of someone who knows the product and does not need to sell it twice. Concrete nouns and materials (ripstop, suede, merino, 300 pairs) over adjectives. Uppercase headlines of two to five words, no full stop. Sentences end. No exclamation marks, no "game-changing", no "elevate", no emoji. Say what a thing is and what it does; let the photography be loud.

Do not invent numbers, dates, awards, reviews or stock claims. A "300 pairs" run is only written if the owner said so; otherwise drop the spec row.

## Palettes (set them on the theme entry; pick one, never invent colours)

Each palette sets three surface tones plus an accent and a secondary. The accent is always a **fill**: buttons, dots, rules and the closing block. Body text always sits on paper, sand or ink, so contrast stays AA in every palette.

- **Concrete** (default, most streetwear and sneaker brands): leave every colour empty. Paper #efebe3, sand #e4ded3, ink #141310, accent safety orange #ff4a17.
- **Night run** (skate, outdoor, technical gear): `brand_color` #d6ff2f, `brand_text_color` #10120a, `accent_color` #4a5348, `background_color` #1a1a17, `surface_color` #232320, `text_color` #f1eee4.
- **Court clay** (sports, tennis, retro sportswear): `brand_color` #ffd23f, `brand_text_color` #16130c, `accent_color` #6b4b3a, `background_color` #f1e9dc, `surface_color` #e6d9c6, `text_color` #191410.
- **Ice** (surf, snow, cold-weather outdoor): `brand_color` #c9f227, `brand_text_color` #0f1412, `accent_color` #2f4a4f, `background_color` #e9eeec, `surface_color` #dbe4e2, `text_color` #101614.

`motion` stays `"none"`: the design brings its own scroll effects.

## Home page, slot by slot

Every section has a **section number** field. Number them in reading order: `00` for the hero, then `01`, `02`… They are printed as a small index beside a hairline and the small label, so they must stay short and never restart.

1. **Hero** (`volt_hero`)
   - `number` `00`. `eyebrow`: the drop or season, four words maximum ("New season", "Restock"; a numbered drop like "Drop 07 · Spring" only if they number their releases).
   - `headline`: 2 to 5 words, the strongest claim in the business. "Own the street", "Built for the cold", "Run the city". Not a sentence.
   - `highlight`: one word from the headline (exact spelling) that gets a short accent underline. Use it once; empty is fine.
   - `text`: one sentence, up to 90 characters, saying what they sell and where.
   - `image`: a product on a plain or single-colour background, portrait framing. Search "sneaker product photography", "<product> on coloured background", "<product> studio". `image_label`: a three-word studio note ("Shot in the studio" only if it was). `side_text`: a vertical line beside the photo — the collection name and season, or the city and the season, from what the owner gave ("Spring 2027 · Vol. 07" is the shape, not a date to copy).
   - `sticker`: one to three words in the round stamp ("New drop", "Restock", "Limited" — only the one that is true right now).
   - Buttons: "Shop the drop" → /shop, second link "How drops work" → /#drops. Use the owner's words if they name something else.
   - `drop_date` (`YYYY-MM-DD HH:MM`) only when the owner gave a real date; otherwise leave it empty and the countdown disappears. `drop_label` three words maximum.
2. **Ticker** (`volt_ticker`): 4 to 6 facts of 1 to 4 words — shipping, returns, sizes, where it is made. Only facts they gave. No slogans.
3. **Product rail** (`volt_rail`): the signature pinned rail. `eyebrow` the drop name, `headline` 2 to 5 words ("Fresh off the line" only if the pieces are new), `text` one sentence. `outline_text` is the giant outlined word behind the products: one or two words, usually the drop name or the season. `limit` 6 to 8. Keep the link to /shop.
4. **Feature** (`volt_feature`): how the product is made, or the story behind the current drop. `headline` 3 to 7 words with a turn in it ("Small runs. No restocks." only if that is their policy, otherwise their own story). `body`: one or two short paragraphs (blank line between), 40 words each at most. `specs`: 3 or 4 label/value rows — only real facts (run size, materials, release day, warranty). Large photo: the product in use or at work; small photo: a detail (lace, label, stitch, sole). Button to /#contact.
5. **Product index** (`volt_index`): shows the Products collection as a typographic list. `headline` 2 to 6 words ("Every pair, one list"), `limit` 5 to 8, link to /shop.
6. **Perks** (`volt_perks`): 3 or 4 promises, title 2 to 4 words, one short sentence each. Shipping, returns, swaps, checkout. Only what the owner told you.
7. **Questions** (`volt_questions`): shows the Questions collection. `headline` two or three words ("Before you order", "Sizing and stock" — name only what they actually offer).
8. **Contact** (`volt_contact`): the closing block, in the accent, with the numbers rules. `headline` an invitation in 2 to 5 words ("Never miss a drop", "Come by the store"). Fill email, phone, address and hours **only** with what the owner gave — an empty field disappears, and the rest spread out. Button: "Join the drop list" → mailto:, or "Visit us" → /#contact. `image`: a person or a detail, it becomes a small tilted card; optional. The contact form is on: write `form_heading`, `form_button_label` and `form_success` in the owner's language, and leave `form_enabled` true.

## Shop page

- **Shop** (`volt_shop`): `number` `01`, `eyebrow` "Shop" or the drop name, `headline` 1 to 4 words, `text` one sentence about the range. The count and the badge filters appear by themselves.
- **Perks** (`volt_perks`): three promises, shorter than on home.
- **Questions** (`volt_questions`): keeps the page from ending on a grid.
- **Contact** (`volt_contact`): short — headline, one sentence, email, button.

## Products and questions

- Products come from what the owner named. Title: 2 to 4 words, their name for it (invent a short name only if they described a product without naming it). Summary: one sentence about material, fit and use, up to 140 characters.
- Price exactly as written, with the currency. `compare_at` only for a real old price; the page then shows "Save N%" by itself. Badge only "New", "Drop", "Last pairs" or similar, and only when the owner said so.
- Keep 6 to 8 products. Add `image_2` to at least three: the second photo appears on hover.
- Photos: the product alone, the same light for the whole catalogue, portrait framing, plain background. The second photo is the product in use or a detail.
- Questions: 3 or 4, covering shipping, returns, sizing and one product-specific worry. Answers are one or two sentences, plain.

## Never

- Never invent prices, dates, run sizes, reviews, awards, press, addresses, phone numbers or emails.
- Never add or remove sections, and never write a paragraph longer than three sentences: the layout breathes, the photos shout.
- Never write a headline longer than 5 words, or a section label longer than 6 — the type is condensed and the layout is set for it.
- Never put a second accent colour in by hand. Changing the theme changes the design; editing copy never does.
- Never use a stock photo of a face as "the founder", and never caption a photo with a claim.
- Never leave the section numbers out of order or unset — they are the page's index.

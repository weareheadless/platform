# Atelier: the recipe

The design is finished. Your job is to fill its slots for this business, in its language, without changing the layout. Keep every section, its order, `_type`, `_version` and `_key`. Change only text, links and photos.

## Voice

Quiet confidence, like a good gallery label. Short sentences. Concrete materials and gestures (clay, linen, gold, thread, "thrown", "hand-stitched") rather than adjectives ("amazing", "high quality"). Never exclamation marks. Headlines are 3 to 7 words, no full stop at the end, sentence case.

## Palettes (set them on the theme entry; pick the one that fits, never invent colours)

- **Bone** (default, most crafts and ceramics): leave every colour empty.
- **Ink rose** (beauty, florals, lingerie): `brand_color` #8c3b4a, `background_color` #f4ebe8, `surface_color` #eadcd8, `text_color` #1e1416.
- **Moss** (botanicals, tea, natural textiles): `brand_color` #4b5b3a, `background_color` #eef0e6, `surface_color` #e1e5d6, `text_color` #161a12.
- **Noir** (jewellery, watches, evening fashion): `brand_color` #b08a4a, `background_color` #efebe4, `surface_color` #e3ddd2, `text_color` #121110.

## Home page, slot by slot

1. **Hero reel** (`atelier_hero`, 3 slides). This is the effect visitors remember: each photo melts into the next as they scroll.
   - Slide 1: what they make, as an object. Eyebrow "New collection" or the season. Headline: the essence of the work ("Objects shaped by hand", "Gold, worn every day"). Text: one sentence saying what and where.
   - Slide 2: the process or the material. Slide 3: the product in use, at home or on a person.
   - Photos: wide, calm, one subject, soft natural light, lots of negative space, no text in the image. Search like "<product> still life soft light", "<craft> hands close up", "<product> styled interior". The three photos should share a colour temperature.
   - Button: "Shop the collection" → /shop. Second link: "Our story" → /#story.
2. **Marquee** (`atelier_marquee`): 4 to 6 promises of 1 to 4 words each, only facts they gave (handmade, where it is made, free returns only if they said so). If they gave fewer facts, use their craft words ("Thrown by hand", "Small batches" only if true).
3. **Featured products** (`atelier_products`): shows the Products collection by itself. Write the eyebrow ("The collection"), a headline about the range, one sentence. Keep limit 4 and the link to /shop.
4. **Story** (`atelier_story`): the maker. Headline names the craft with a twist ("Clay, fire and a great deal of patience"). Body: two short paragraphs from their own description: how it is made, then why. Signature: the owner's first name or "The studio". Photos: large = hands at work; small = a detail (tool, material, texture).
5. **Lookbook** (`atelier_lookbook`): 5 or 6 photos of the products in real settings, captions 2 to 5 words each. Vary close-ups and wide shots.
6. **Promises** (`atelier_promises`): three promises with a short sentence each. Only what they told you (shipping, returns, materials, where it is made). If they gave none, use making facts only where true ("Made in small batches").
7. **Journal** (`atelier_journal`): leave as it is; it appears when they publish blog posts.
8. **Questions** (`atelier_questions`): shows the Questions collection. Write the headline only.
9. **Contact** (`atelier_contact`): headline is an invitation in 3 to 6 words ("Come and see the work", "Visit the studio"), true for this business. Fill email, phone, address and hours ONLY with what the owner gave; leave a field empty otherwise (it then disappears). Button: "Write to us" → mailto: their email, or /#contact if none. Photo: a texture or detail, it sits at low opacity behind the text. The contact form is on: write `form_heading`, `form_button_label` and `form_success` in the owner's language, short and warm, and leave `form_enabled` true.

## Shop page

`atelier_shop`: eyebrow "Shop", headline "The collection" or a name for their range, one sentence about how things are made. Keep the promises and contact sections, adapted the same way.

## Products and questions

- Products come from what the owner named. Title: the product's name (2 to 4 words; invent a short evocative name only if they described a product without naming it, e.g. "Dune vase"). Summary: one sentence about material and use. Price only if they gave it, exactly as written. Badge only "New" or "Bestseller" when they said so.
- The template's sample products (Dune vase, Tidal bowls…) are replaced by theirs. If they named no products, keep the samples and tell them to replace them in Content.
- Photos for products: the object alone on a plain background, the same light for all, portrait framing. A second photo (image_2) shows it in use or in detail.

## Never

- Never invent prices, reviews, awards, press, addresses, phone numbers or emails.
- Never add or remove sections, and never write long paragraphs: this design breathes.
- Never use stock photos of people's faces as "the founder".

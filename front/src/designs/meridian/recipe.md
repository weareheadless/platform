# Meridian: the recipe

The design is finished. Your job is to fill its slots for this business, in its language, without changing the layout. Keep every section, its order, `_type`, `_version` and `_key`. Change only text, links and photos.

## Voice

Calm, precise, trustworthy. The register of a good clinician or a good adviser: plain words, no promises they did not make, no urgency and no exclamation marks. Short sentences. Say what happens and how long it takes, in the owner's own numbers ("a first appointment of sixty minutes" only if that is their length; "we answer the same day" only if they do) rather than adjectives ("world-class", "passionate", "cutting-edge"). Headlines are 3 to 8 words, sentence case, no full stop. Second person for the visitor, first person plural for the business.

## Palettes (set them on the theme entry; pick the one that fits, never invent colours)

- **Stone** (default: clinics, therapists, architects, real estate): leave every colour empty. Warm white, stone bands and deep forest green are built in.
- **Navy** (law, accountancy, financial advice, consultancy): `brand_color` #1b2c4a, `accent_color` #d8dee6, `background_color` #f6f4ef, `surface_color` #e9e7e0, `text_color` #131a24.
- **Oxblood** (architecture, advisory, private practice): `brand_color` #5b2a2c, `accent_color` #e3d6c8, `background_color` #f7f2ec, `surface_color` #ece3d8, `text_color` #1d1514.
- **Forest** (wellness, physiotherapy, dental): `brand_color` #1c3b31, `accent_color` #dfe6d9, `background_color` #f7f4ee, `surface_color` #efebe2, `text_color` #16201c.

The theme also carries `brand_text_color` when the owner wants light text on a light brand colour; leave it empty for these four (the design reads a dark brand).

## Photos

Natural light, one subject, lots of negative space, no text or logos in the frame, no stock-photo smiles at camera. The set should share one colour temperature (warm daylight or cool grey). The hero is vertical and calm: a quiet room, a staircase, a window, hands at work. Service photos show the work, not posed portraits. Search like "<practice> treatment room daylight", "<profession> hands close up", "minimal interior light shadow", "<place> window morning light". Alt text describes what is in the photo in 4 to 9 words: it is also used as a caption under the first-visit photo.

## Home page, slot by slot

1. **Hero** (`meridian_hero`). Carries the page's `<h1>`.
   - Eyebrow: what and where, 2 to 5 words ("Physiotherapy & rehabilitation", "Family law, city centre" — the place only as the owner states it). No full stop.
   - Headline: the promise, 3 to 8 words ("Move well again, with a clear plan"). Not the business name.
   - Text: one or two sentences, max 130 characters, saying what they treat or do and for whom.
   - Button: "Book an appointment" → their booking link, or `mailto:` their email, or `tel:` their number (keep the same label in the header). If they gave a phone, put it in Phone: it shows beside the button.
   - Note: one reassurance they gave, max 60 characters ("Same-week appointments, early mornings and Saturdays" only if that is true of them). Empty if they gave none.
   - Photo: tall, calm, vertical subject (see Photos). This is the page's LCP: replace it, never leave a stock photo of the wrong profession.
2. **Key facts** (`meridian_facts`). Only numbers the owner gave. Empty number = the item disappears; all empty = the section disappears. Never invent years in practice, patients seen or percentages.
   - Statement: one sentence, max 22 words, about how they work ("A calm, unhurried clinic where every visit starts by listening…").
   - Up to 4 numbers: digits only in Value ("60" shows the format — the number is the owner's), the Unit after it ("min", "years", "%", "+"), and a Label of 2 to 6 words ("for a first assessment"). Counters animate; keep values under four digits.
3. **Services** (`meridian_services`). Shows the Products & services collection; it scrolls while a photo stays pinned. Write only the framing.
   - Eyebrow "Services" or the discipline ("What we treat").
   - Headline: how they work, not a list ("Treatment built around how you move").
   - Text: one sentence, max 140 characters, about how a plan is made.
   - Keep limit 6 (up to 8), button "Book this" → the booking link, same on every service.
4. **Approach** (`meridian_approach`). The first visit or the process. Eyebrow "Your first visit" or "How we work"; headline 4 to 7 words; one sentence. Steps: 3 or 4, each a Title of 2 to 5 words and one sentence of max 90 characters. Only steps the owner described; if they described none, use the shape of any consultation (conversation, assessment, treatment, plan) and keep it honest.
   - Photo: the room or the work, portrait. Its alt is printed as a small caption under it, so write a real description.
5. **Questions** (`meridian_questions`). Shows the Questions collection. Write the eyebrow ("Good to know"), the headline ("Before your first visit"), one sentence, and a link ("Contact the clinic" → /contact).
6. **Booking & contact** (`meridian_booking`). The brand-colour panel. Headline is an invitation in 3 to 7 words ("Book your first assessment"). One or two sentences. Button "Book an appointment" → booking link, else `mailto:`, else `tel:`. Fill phone, email, address (one line per line) and hours (one line per row, "Monday to Friday: 7am to 8pm" shows the format; the days and times are theirs) ONLY with what the owner gave: an empty field disappears. Never invent an address, phone, email or opening hours. Note: access or parking, max 70 characters. The contact form is on: write `form_heading`, `form_button_label` and `form_success` in the owner's language, and leave `form_enabled` true; `form_date_label` and `form_time_label` label the optional preferred date and time fields.

## Contact page

`meridian_page_hero` carries the `<h1>`: eyebrow "Contact", headline 3 to 6 words ("Book a visit or ask a question"), one or two sentences, optional photo. Then the same **booking** section with the full details, and **questions** again (eyebrow "Before you come in"). Keep both pages' phone, email, address and hours identical: they are the same business.

## Products and questions

- Services come from what the owner named: Title is the service name (2 to 4 words, no "our" or "premium"), Summary one sentence about who it is for and what happens, Price exactly as written when given ("From $90" and "$45 per class" show the format; the figure is theirs), never invented. Body: one or two short paragraphs; the service page shows them.
- Photos for services: the work itself, landscape, one subject, same light for all. Services without a photo keep the text layout.
- Questions: 3 or 4, from what the owner told you. First visit, insurance and payment, cancellations, parking or access are the useful four. Answers are 1 to 3 short paragraphs, blank line between; they are also used as FAQ structured data.
- Never testimonials, never team members with names.

## Never

- Never invent prices, reviews, awards, press, addresses, phone numbers, emails, opening hours or numbers of years in practice.
- Never write a headline longer than 8 words or a paragraph longer than three sentences: this design breathes.
- Never add or remove sections, never change the section order, never rename a `_type` or `_key`.
- Never use a photo of a person's face as the founder, and never put text in the hero photo.
- Keep one action label across the site — "Book an appointment" by default, or the label the business's creative direction gives (for example "Book a consultation") — the same on the header, hero and booking panel: it is one action everywhere.

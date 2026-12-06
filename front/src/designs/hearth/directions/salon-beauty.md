# Hearth salon & beauty: the creative direction

A salon, barber, nail bar or beauty studio sells a small transformation: someone walks in carrying a week, sits down, and walks out looking like themselves again. The design has to carry that feeling of being looked after. The page should feel like a calm, pretty room with good light and a clean mirror: unhurried, a little indulgent, nothing clinical. Buyers are people choosing who they trust with their hair, nails or skin; they want to know quickly what is offered, how much it costs, and whether they can book.

## Mood

Calm and flattering, not glossy "beauty industry" and not medical. Closer to a lovely dressing room than to a spa brochure. Warm, soft, a touch of glamour. No neon, no stock photo of a model with perfect teeth, no "pamper yourself!" exclamation marks.

## Type and colour

Hearth's Plum palette is made for this (`brand_color` #7c3b5a, `background_color` #f8ecdf, `surface_color` #ecd9cb, `text_color` #281820). Its display face stays as it is: it gives warmth to plain nouns.

## Signals that make it feel premium

- **Specificity instead of adjectives.** Name the treatment, the step, the thing that gets done ("Cut, wash and a proper dry", "Shellac in the colour you choose", "Hot towel, then the detail work"). Never "luxury experience" or "expert stylists" as a claim.
- **The treatment list as the centre.** `hearth_deck` shows the Products collection as five tilted cards — make them five services ("Cut and finish", "Colour and gloss", "Bridal updo"). `eyebrow` names the range ("The menu", "What we offer"), `headline` in 3 to 6 words, `count_label` the words after the number ("on the menu", "treatments to book") or empty. `price` is exactly as the owner wrote it ("from £40"); leave it empty if they gave none and the chip disappears.
- **Booking as a first-class action.** Hearth has no form section: the Visit banner's (`hearth_banner`) call to action is the booking step (`mailto:` when they gave an email, `tel:` when they gave a phone), and its note says in three lines what to include (what you want, when, anything else), how fast they answer, and how the booking is confirmed. Plan the site so the Visit page reads as the way to book, not as a contact card.
- **Photographs of results and detail** rather than of the "experience": a finished cut from the back, a close-up of a manicured hand, the chair by the window, the shelf of colours. Hands only doing something specific (cutting, painting, mixing), never posing. No before/after faces.

## Voice

Warm, direct, second person, no hype ("come in, we will sort it out", "you walk out feeling like yourself again"). Short sentences. Keep the tone light and personal, not salesy. Prices and promises only as given.

## Page shape for this business

Home carries the promise, the treatment list (as Products), the process in three steps, a clear booking call to action and the facts (hours, where). The Visit page becomes the booking page: what they need from the caller, the form, the hours, the address.

## What must never appear

Invented prices, hours, guarantees, "award-winning", "celebrity" clients, review scores, staff photos with names the owner did not give, or a before/after pair of someone else's face.

## Sample words that must not survive

The design's starter was a bakery, so its examples and small labels name bread, coffee, an oven and a counter ("4 on the counter", "Out of the oven", "See what's baking", "Baked fresh this morning", "Hot from the oven", "Come in, the oven's on", "Baked here, every morning"). Every one must be replaced, including the ones that look decorative: the ribbon stickers, the stamps, the eyebrow line above a list and the small print under a button. A label that has nothing true to say becomes a treatment, a room or nothing at all — never a bakery word.

The deck's `count_label` is the words after the number of cards (the bakery wrote "on the counter"): write the true thing for these treatments ("on the menu", "treatments to book") or leave it empty. Its `eyebrow` names the range in the business's words. The deck's card labels (`badge`) are the design's "Daily", "Weekends" and so on: each becomes the true nature of that service ("New", "For events", "Seasonal") or empty.

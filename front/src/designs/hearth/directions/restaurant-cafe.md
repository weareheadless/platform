# Hearth restaurant & café: the creative direction

A restaurant or café lives and dies on appetite: the design has to make the food feel close enough to smell. The page should read like a warm room you can already picture yourself in — the light, the plates, the first thing you would order. Buyers are hungry people choosing where to spend an evening or a lunch hour; they want to know quickly what kind of place it is, what is on the menu, and whether they can get a table.

## Mood

Generous and inviting, not formal and not a fast-food rush. Closer to a loved local dining room than to a hotel restaurant. Warm, real, a little lived-in. No cliché "fine dining" grandeur, no stock shots of empty candlelit tables, no exclamation marks about "fresh" or "homemade" unless the owner said so.

## Type and colour

Hearth's Marigold palette is the default and fits most cafés and family restaurants: leave every colour empty. For a pizzeria, taqueria, food truck or tapas bar, use Tomato (`brand_color` #b13318, `background_color` #fbf0dd, `surface_color` #f0dcbc, `text_color` #2a1910). The display face stays as it is: it gives warmth to plain nouns.

## Signals that make it feel premium

- **Specificity instead of adjectives.** Name the dish, the ingredient, the thing on the plate ("Charred sourdough, whipped brown butter, anchovy" rather than "delicious sharing plates"). Never "mouth-watering", "artisanal", "made with love".
- **The menu as the centre of the page.** Hearth's Menu section (`hearth_menu`) is the whole Products collection on a printed card with dotted leaders. Write every item the way a good menu names it: the dish in 1 to 4 words, `summary` one sentence that names an ingredient or a technique, `price` exactly as the owner wrote it. A café lists the same way as a restaurant — only the dishes differ.
- **The deck as the first taste.** `hearth_deck` shows five cards; make them five dishes worth crossing town for. `eyebrow` names the moment ("From the kitchen", "Today's specials"), `headline` the range ("Dishes we are known for"), and `count_label` the words after the number ("on the menu", "to start with") or empty. The small `badge` on each product is the design's "Daily" / "Weekends": it becomes "Chef's pick", "Vegan", "To share" only when the owner said so.
- **Bookings as a first-class step.** Hearth has no reservation section: the banner (`hearth_banner`) is the invitation that is not the main CTA. Use it for "Book a table", "Private dining" or "Takeaway": headline 3 to 8 words, one sentence on what happens next, then 2 or 3 short note lines (party size, notice needed, how to pay). The `cta_url` is `tel:` when they gave a phone, `mailto:` when they gave an email. The Visit page's banner does the same job.
- **Photographs of food, not of "dining".** Real dishes, warm daylight, shallow depth of field: search "<dish> on a plate", "<ingredient> close up", "<dish> on a table". Hands only doing something (pouring, plating), never posing. The room shots show the actual kind of place — the counter, the window, the room — not a stock portrait of a waiter.

## Voice

Warm, direct, second person, present tense ("come in", "grab the window seat", "order at the counter"). Name real things: what is on the pass, what time the kitchen opens, which dish to order first. Prices and promises only as given.

## Page shape for this business

Home carries the appetite: the hero names the place and one reason to come, the ribbon repeats the true facts (opening days, whether they take walk-ins, whether they take reservations), the deck and menu lead with the dishes, the story is the people in the kitchen, the snapshots show the room, and the banner is the booking. The Visit page holds the full menu, the hours and the way there.

## What must never appear

Invented prices, hours, a menu the owner did not describe, "Michelin", review scores, "voted best", a chef's name the owner did not give, or a photo of a different cuisine than the one they cook.

## Sample words that must not survive

The design's starter was a bakery, so its examples name bread, an oven and a counter ("Baked fresh this morning", "See what's baking", "Out of the oven", "Hot from the oven", "on the counter", "Flour, water, salt and a very early alarm", "Come in, the oven's on", "Baked here, every morning", "4am · the oven goes on", "36 h · for every sourdough", "a big box of pastries", "a cake, a tart"). Every one must be replaced for a restaurant — including the ribbon stickers, the stamp and the small print. A café may keep a little of the bakery warmth, but only if the owner actually bakes; otherwise a label that has nothing true to say becomes a dish, a room or nothing at all. The deck's `count_label` is the words after the number ("on the menu", "to start with") or empty.

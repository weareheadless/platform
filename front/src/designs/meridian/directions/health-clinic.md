# Meridian health clinic: the creative direction

A physiotherapy practice, dental clinic, therapy room or specialist clinic sells something quieter than a product: being taken seriously, and a plan you can follow. The design has to carry that trust — calm, precise, never urgent, never gimmicky. The page should feel like the good waiting room: light, order, clear next steps, nothing to be anxious about. Buyers are people with a problem they have put off; they want to know quickly whether this is a careful, qualified place, what it treats, and how easy it is to book.

## Mood

Calm and clinical-comforting, not institutional and not spa-wellness. Closer to a light consulting room than to a hospital corridor or a retreat. Plain, warm, precise. No stock-photo smiles at camera, no "world-class care" as a claim, no before/after transformations.

## Type and colour

Meridian's Forest palette fits most health practices (`brand_color` #1c3b31, `accent_color` #dfe6d9, `background_color` #f7f4ee, `surface_color` #efebe2, `text_color` #16201c). A practice that wants a softer, neutral read can use Stone (leave every colour empty). Leave `brand_text_color` empty: the design reads a dark brand.

## Photos

Natural light, one subject, lots of negative space, no text or logos, no posed faces. The hero is vertical and calm: a quiet treatment room, a window, hands at work. Service photos show the work itself, not portraits. Search "<practice> treatment room daylight", "<profession> hands close up", "minimal interior light shadow", "<place> window morning light". Alt text in 4 to 9 words describes the photo; it is also the caption under the first-visit photo.

## Signals that make it feel premium

- **Say what happens and how long it takes**, not how it feels: "we explain what we find in plain words", "a plan you can follow, written down". Any duration or count comes only from the owner. Never "passionate", "cutting-edge", "state-of-the-art".
- **Key facts (`meridian_facts`) count only what the owner gave.** An empty number hides the item, all empty hides the section. Never invent years in practice, patients seen or success percentages. A dentist counts chairs, days open or minutes for a first check; a therapist counts session length or days open.
- **Services (`meridian_services`) show the Products collection scrolling beside a pinned photo.** Write only the framing: `eyebrow` the discipline ("What we treat", "Services"), `headline` how they work, not a list ("Care built around how you move", "Treatment that starts with listening"), `text` one sentence on how a plan is made. Keep `limit` 6, button "Book this" → the booking link on every service.
- **Approach (`meridian_approach`) is the first visit or the process.** Eyebrow "Your first visit"; headline 4 to 7 words; steps 3 or 4 with a 2-to-5-word title and one honest sentence each (conversation, assessment, treatment, plan). Use the owner's real process if they described one; otherwise use the shape of any consultation.
- **The booking panel (`meridian_booking`) is the one action.** Headline an invitation in 3 to 7 words ("Book your first appointment"). Button "Book an appointment" (the default action label, kept the same everywhere) → booking link, else `mailto:`, else `tel:`. Fill phone, email, address and hours only with what the owner gave.

## Voice

Calm, precise, second person for the visitor, first person plural for the practice. Short sentences, plain words, no urgency and no exclamation marks. Headlines 3 to 8 words, sentence case, no full stop.

## Page shape for this business

Home leads with the promise and one reassurance, then the facts, the services, the first-visit steps, the questions and the booking panel. The Contact page repeats the booking details and the questions, with phone, email, address and hours identical to home.

## What must never appear

Invented prices, years in practice, patient counts, success rates, reviews, awards, staff names, addresses, phone numbers, emails or hours. Never a testimonial, never a named team member, never "book online instantly" unless the owner gave a booking link.

## Sample words that must not survive

The design's starter was a physiotherapy clinic, so its examples name movement, joints and Pilates ("Move well again, with a clear plan", "physiotherapist", "post-surgery rehabilitation", "manual therapy", "clinical Pilates", "sports massage", "sports injury", "reformer", "movement, strength and joint tests", "and a Pilates studio", "hands-on treatment and guided exercise"). Every one must be replaced with this discipline's own words — a dental clinic writes "check-up", "scale and polish", "teeth whitening"; a therapist writes "first session", "counselling", "anxiety". The "3 rooms and a Pilates studio" fact becomes rooms and a treatment or surgery space, or is dropped. The facts' units and labels ("min", "years", "days") stay only where they are true.

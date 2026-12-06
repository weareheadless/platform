# Prism creative agency: the creative direction

A branding studio, design agency or creative shop sells work that is seen before it is explained: a name, a look, a campaign that makes a business feel inevitable. The design already is that argument — dark, luminous, exact — so the copy has to be just as disciplined. The page should feel like the studio's own portfolio: confident, a little technical, never trying too hard. Buyers are founders and marketing leads deciding who they trust with their brand; they want to know fast what the studio is good at, how it works, and whether there is a slot.

## Mood

Precise and self-assured, not trendy and not self-congratulatory. Closer to a senior creative explaining a decision than to a portfolio brag. Calm, exact, a little technical. No "we are passionate about", no exclamation marks, no awards wall of invented trophies.

## Type and colour

Prism's Ultraviolet palette is the default for studios and agencies: leave every colour empty. For a studio that leans toward film, photography or music, use Ember (`brand_color` #ff8a4c, `accent_color` #ff4f9a, `background_color` #08060a, `surface_color` #141017, `text_color` #f4ecea). `brand_text_color` stays empty in every palette.

## Signals that make it feel premium

- **The hero (`prism_hero`) is one claim, not a description.** `eyebrow` a fact about availability ("Booking projects for spring", "A few slots open this season"), `headline` 3 to 7 words of what they do ("We design and build what comes next", "Brands that feel inevitable"), `text` 20 to 35 words on who they are and for whom. No client names in the headline.
- **The tool ribbon (`prism_marquee`) names real disciplines, not a résumé.** `label` "Disciplines" or "What we do", and 5 to 10 items of 1 to 3 words that the owner actually named ("Brand identity", "Campaigns", "Art direction", "Motion"). Drop any tool the agency does not use.
- **Services (`prism_services`) show the Products collection as glass cards.** Write the eyebrow ("Services"), a headline of 3 to 6 words ("Ways to work with us"), one sentence on scope and price, and the card link ("Details"). Keep `limit` 4.
- **The studio section (`prism_about`) is the people, honestly.** Headline 3 to 6 words ("A small team, on purpose"). `stats` count only what is true: people in the studio, hours to a first reply, weeks for a project, years running. Never invented clients, awards or revenue. Photo: the workspace or a detail of the craft, never a stock portrait as "the team".
- **Process (`prism_process`) uses the owner's own steps.** If they gave none, use discover, define, design, build, launch. Each step a 2-to-4-word title, one or two sentences, and a `meta` of 1 to 4 words (a week, a phase, a deliverable).
- **The closing panel (`prism_contact`) is an invitation, not a form dump.** Headline 3 to 6 words ("Tell us what you are building"), one or two sentences on what happens after they write, button "Book a call" (or "Start a project") → booking link or `mailto:`. Fill email, phone, address and hours only with what the owner gave.

## Photos

Dark, quiet and specific: an object on black, a lit surface, glass or metal, a workspace at night, a texture of the craft (a lens, a printed sheet, a keyline). One subject, lots of negative space, no faces, no readable text, no bright skies. Search `dark abstract glass light`, `studio desk night`, `equipment close up dark`, `material texture black`. A bright photo behind the hero washes out the light field.

## Voice

Calm, exact, a little technical, never cold. Short declarative sentences, concrete nouns (brand, flow, type, prototype, week, call). One idea per sentence. Labels and meta 1 to 4 words, never a sentence.

## Page shape for this business

Home leads with the claim and the tags, then the disciplines, the services, the people, the process, the recent work and the invitation to talk. The Contact page repeats the invitation and the questions.

## What must never appear

Invented clients, awards, testimonials, press, revenue, addresses, phone numbers or emails. Never a client-logo wall, never a fake case study, never a stock face as "the team".

## Sample words that must not survive

The design's starter was a web design studio, so its examples name a specific discipline and toolset ("We design and build what comes next", "Brands, products and websites", "websites", "product design", "design sprint", the tool ribbon "Figma, Astro, React, TypeScript, Blender, After Effects, Framer, WebGL", "A typical website", "From first call to launch", "Four ways to work with us"). These describe one kind of studio. For an agency that does not build websites, "websites", "product design" and "design sprint" must go, replaced by what the owner actually does; the tool ribbon is replaced by their disciplines; "We design and build" becomes what they actually make ("We name and shape brands", "Campaigns people remember"). Keep only the tools and services the owner named — if they named none, keep the samples and flag them for replacement in Content.

import type { PageContentBlock } from "../../../../../emdash-env";

/** The engine page copy as code (SITE-STANDARD rule 1). */
export const ENGINE_PAGE = {
	title: "How the engine finds an opportunity — weareheadless",
	description: "The full method, published: fourteen detectors, the exact thresholds they fire at, how a priority is computed, and what we do not buy. SEO without the black box.",
	image: "/_emdash/api/media/file/01MA5XDT71S5YVHQXBY5JSMJHA.jpg",
	content: [
		{
				_type: "studio_engine_hero",
				_version: 1,
				_key: "studio-hero",
				eyebrow: "THE ENGINE / PUBLISHED IN FULL",
				title_a: "How we decide",
				title_b: "what to work on.",
				lede: "Most SEO is sold as a mystery: an audit arrives, a number is attached, and no one can say where it came from. This page is the opposite of that. It is the actual rule set the engine runs — the signals it reads, the threshold at which each one becomes a proposal, and the arithmetic that orders them.",
				note: "Written from the running code, not from a deck. Where a rule is a judgement call, it says so.",
				nav_on_this_page: "ON THIS PAGE",
				nav_back: "Back to the studio",
				sections: [
						{
								id: "chain",
								label: "The chain"
						},
						{
								id: "evidence",
								label: "What it reads"
						},
						{
								id: "detectors",
								label: "The fourteen detectors"
						},
						{
								id: "score",
								label: "How it ranks"
						},
						{
								id: "worked",
								label: "A worked example"
						},
						{
								id: "honest",
								label: "What it will not claim"
						},
						{
								id: "roadmap",
								label: "What is coming next"
						}
				],
				anchor_id: "top"
		},
		{
				_type: "studio_engine_chain",
				_version: 1,
				_key: "studio-chain",
				eyebrow: "01 / THE CHAIN",
				title_a: "Evidence,",
				title_b: "not opinions.",
				lede: "Every piece of work is the end of one chain. Nothing reaches a proposal unless something downstream of it can be pointed at.",
				steps: [
						{
								n: "01",
								title: "A signal is collected",
								body: "Search Console, a crawl of the site, search results for a query, the pages that rank, an AI answer, or a research note. Each is recorded with its source and the time it was observed."
						},
						{
								n: "02",
								title: "It becomes evidence",
								body: "Normalized into one record with a declared kind, dimensions and units. A number never arrives without where it came from, and an old record is superseded rather than deleted."
						},
						{
								n: "03",
								title: "A detector reads it",
								body: "Fourteen rules, each requiring a specific kind of evidence. If that evidence is missing the detector reports itself as disabled rather than empty — an empty board means no gap, never no data."
						},
						{
								n: "04",
								title: "A proposal is made",
								body: "What the change is, why it exists, what it is worth, what it costs, and the evidence behind it. The system proposes; a person accepts, parks or rejects."
						},
						{
								n: "05",
								title: "Delivery is verified",
								body: "A baseline is recorded before anything publishes. After it ships, the same metric is read again and the verdict is a measured delta — not an impression that it probably helped."
						}
				],
				anchor_id: "chain"
		},
		{
				_type: "studio_engine_evidence",
				_version: 1,
				_key: "studio-evidence",
				eyebrow: "02 / WHAT IT READS",
				title_a: "Two legs, scored,",
				title_b: "not gated.",
				lede: "An opportunity stands on two kinds of evidence: why it matters to the business, and how it can actually be won. They are scored separately and shown separately, because folding them into one number is where SEO reporting usually stops being true.",
				legs: [
						{
								tag: "WHY",
								title: "Business evidence",
								body: "What you sell, who buys it, the words your customers use, and what a converted customer is worth. This is what stops a site being told to chase traffic that will never buy.",
								items: "Offers and services\nAudience and market\nResearch findings\nQuestions customers ask"
						},
						{
								tag: "HOW",
								title: "Search evidence",
								body: "Where the site actually appears, what it competes against, and how far it is from winning. Measured on your own domain, not inferred from an industry benchmark.",
								items: "Impressions, clicks, position\nCrawl and page health\nCompetitor coverage\nAI answer citations"
						}
				],
				missing_title: "A missing leg is shown, not hidden",
				missing_body: "An opportunity with only one leg is still valid and still visible — often it is the best work available. What changes is the score, and the board says which leg is missing so you can see why it ranks where it does. What the engine will not do is fill the gap with a guess.",
				honesty_title: "Observed and estimated are never added together",
				honesty_body: "Impressions your site received and a provider’s estimate of what a market searches are different claims. They are recorded as different kinds of evidence and never summed into one total, because a total that mixes them cannot be argued with.",
				anchor_id: "evidence"
		},
		{
				_type: "studio_engine_detectors",
				_version: 1,
				_key: "studio-detectors",
				eyebrow: "03 / THE FOURTEEN DETECTORS",
				title_a: "The exact rules,",
				title_b: "including the thresholds.",
				lede: "Each row is one rule that can raise a proposal. The middle column is the condition it fires on, as it is implemented. Nothing else raises an opportunity, and a rule that cannot see its evidence declares itself disabled rather than staying silent.",
				column_code: "ID",
				column_name: "What it finds",
				column_fires: "Fires when",
				column_play: "The work it proposes",
				footnote: "Thresholds shown are the implemented values: 10 searches or 10 impressions as the demand floor, 2% as the low click-through rate, 3 pages for a systemic crawl issue, 3 places for a decline, 2.5 seconds for a slow page. They are constants in the code, not intentions.",
				anchor_id: "detectors"
		},
		{
				_type: "studio_engine_score",
				_version: 1,
				_key: "studio-score",
				eyebrow: "04 / HOW IT RANKS",
				title_a: "A priority you",
				title_b: "can argue with.",
				lede: "Every proposal carries the numbers that ordered it. The score asks which page is worth writing first, given what a visitor to it is worth: the clicks a month the play could add, times the chance of winning it, times what the searcher is trying to do, times what one of those visitors is worth to this business. Effort is not in it. Because the product spans orders of magnitude, it is placed on a declared log scale.",
				formula: "incremental clicks = market × target CTR − clicks already earned",
				formula_note: "The market is your measured search demand, reconciled with what your rank lets you see: a page ranked 40th is shown for a sliver of the searches a query gets, so a small impression count is the consequence of the rank rather than evidence of a small opportunity. The target click-through rate comes from a declared curve by position. Under 10 impressions a month the engine refuses to estimate until one search-result snapshot resolves the query.",
				terms: [
						{
								label: "Worth",
								body: "Expected additional clicks a month, from the formula above, against the market rather than against the impressions you happen to have today. A defect with no traffic of its own is never given an invented click count."
						},
						{
								label: "Chance of winning",
								body: "How close you already are, the authority gap, page strength, how crowded the result page is, and what kind of play it is."
						},
						{
								label: "Intent",
								body: "What the searcher is trying to do, from the topic’s own intent: a transactional query is somebody with the wallet out, an informational one is somebody forming an opinion. A declared multiplier, not an equal step — measured, the same page at the same demand and rank scored 1.6 as informational and 7.2 as commercial."
						},
						{
								label: "Visitor value",
								body: "What one converted visitor to this page is worth, relative to the site’s best offer. Declared by you and it counts in full; estimated by the model from a price published on the page and damped to 0.6, because it has not been confirmed by the person who owns the number; unknown takes a declared floor of 0.25 instead of a plausible-looking guess, and the card says so."
						},
						{
								label: "Relevance",
								body: "Where the commercial judgement came from, as a declared table rather than a guess: a fact from your business or a topic rated against it counts in full, a model’s weaker topic rating counts 0.6, and an unknown relevance is dampened to a quarter. The source is stored on the row and printed on the card."
						},
						{
								label: "Freshness",
								body: "Evidence halves in value every 14 days, and a stored score is recomputed at the end of every pipeline run rather than frozen when the row was first seen. Accepted work is left alone: a number cannot move under a brief someone is already writing."
						},
						{
								label: "Completeness",
								body: "Both legs score full weight, one leg scores 0.6, none scores 0.25. The multiplier is visible on the proposal."
						}
				],
				ceilings_title: "What is deliberately capped",
				ceilings_items: "A proposal that needs investigation is capped between 6 and 12 depending on whether its demand was measured, so a question can never outrank work that is ready.\nA finding whose demand is measured but whose fix is unquantified is capped at 18. Research backlog is capped at 4, and a question nobody has been shown to search sits at 3.\nA technical defect is capped at 14 and ordered by severity and reach — never by a fabricated click count. Reach is the demand the page already carries.\nAt most 100 open proposals per site. Overflow parks with a stated reason; nothing is deleted.\nThe board is ordered by evidence class before score: measured work first, then estimated, then technical, then hypotheses. A projection never displaces a measurement, however large its number.\nWhen one issue spans many pages, the grouped demand is capped at 300 impressions for scoring. Summing 120 pages pins every site-wide fix at the ceiling and erases the ranking it was meant to express. The raw demand stays in the evidence.\nA winnability score that is entirely assumed cannot reach the top band. If no stored difficulty, no referring-domain comparison and no crawled target page exist, the row is capped and labelled rather than scored as a fair fight.",
				anchor_id: "score"
		},
		{
				_type: "studio_engine_worked",
				_version: 1,
				_key: "studio-worked",
				eyebrow: "05 / A WORKED EXAMPLE",
				title_a: "One query,",
				title_b: "the whole arithmetic.",
				lede: "This is a real pattern from a connected site, rounded for legibility. Every number below is one the engine stores and shows on the proposal, so you can redo the sum yourself and disagree with it.",
				input_title: "What was observed",
				step_title: "What the engine does with it",
				result_title: "Why it is money, and not a forecast of revenue",
				anchor_id: "worked"
		},
		{
				_type: "studio_engine_honest",
				_version: 1,
				_key: "studio-honest",
				eyebrow: "06 / WHAT IT WILL NOT CLAIM",
				title_a: "The limits,",
				title_b: "stated up front.",
				lede: "Transparency is not a page that lists every data source. It is a system willing to say what it cannot know. These are the honest gaps, and each one is enforced in code rather than left to judgement.",
				items: [
						{
								title: "It will not promise a ranking",
								body: "A click-through curve is a declared assumption, not a guarantee. Search results, advertising and AI answers all change what a position is worth, and the estimate says so on every card that carries one."
						},
						{
								title: "It will not call overlap a problem",
								body: "Two of your pages ranking for one query may be cannibalisation or may be a healthy result set. The engine raises it as a question to investigate, not a task to execute."
						},
						{
								title: "It will not diagnose a decline",
								body: "A dropped position has many possible causes. The detector reports the movement and the window it happened in, and refuses to prescribe a refresh from the movement alone."
						},
						{
								title: "It will not invent demand",
								body: "A question generated from what you know about your business is not a search. It is scored as unmeasured, capped at 3, and marked as needing validation before it can climb."
						},
						{
								title: "It will not publish on its own",
								body: "The system proposes. You accept, park or reject. Nothing reaches your live site without an explicit approval, and every proposal carries the evidence it was built from."
						}
				],
				anchor_id: "honest"
		},
		{
				_type: "studio_engine_roadmap",
				_version: 1,
				_key: "studio-roadmap",
				eyebrow: "07 / WHAT THE NEXT RELEASES ADD",
				title_a: "Already paid for.",
				title_b: "Not yet wired.",
				lede: "The engine buys data on one condition: that it reaches a decision you see on the board. Where it does not yet, the data is still paid for and still arriving every month. Each row below is upside already bought — a capability the next release finishes, not a purchase still to make.",
				lead: "SHIPPING TODAY",
				lead_body: "Fourteen detectors, the two-leg scoring model, the demand map, monthly keyword and search-result collection, AI citation checks, the click forecast on every card, and the approval and delivery chain.",
				column_capability: "What the next release adds",
				column_adds: "What it will do for you",
				column_from: "The data we already hold",
				rows: [
						{
								capability: "A verdict on every delivered page",
								adds: "You learn whether the page we shipped earned the clicks its card forecast — not only whether its position moved.",
								from: "The click forecast is already printed on every card, and a baseline is already taken the moment you accept."
						},
						{
								capability: "Seasonal scheduling",
								adds: "A topic that peaks in December is written for December, instead of the month it happened to be found.",
								from: "Twelve months of search trend is already inside the keyword data we buy, at no extra cost."
						},
						{
								capability: "A difficulty gate",
								adds: "A topic your site cannot realistically win stops reaching your queue, however large its demand.",
								from: "Difficulty ships in the same purchase as the volume, and is already measured."
						},
						{
								capability: "A page that contradicts you, raised as work",
								adds: "A page still stating the old address, hours or price becomes a proposal with the correction on it.",
								from: "The crawler already reads and compares it; today the finding stops before the board."
						},
						{
								capability: "A slow revenue page, raised as work",
								adds: "A commercial page failing its speed budget becomes a task with a measured before and after.",
								from: "Performance is already measured on a schedule and kept in its own report, with a history to compare against."
						},
						{
								capability: "Internal links as a proposal",
								adds: "A specific link to add — from this page to that one, for this query — with the same evidence as a content change.",
								from: "The link graph between your pages is already crawled and stored."
						}
				],
				parked_title: "What we deliberately do not buy",
				parked_body: "A data product is bought only when all three hold: something we already run produces it, something consumes it and the consumption reaches a decision you make, and a reviewer can tell from it when it is wrong. OnPage crawl is not bought because our own crawler produces the same facts. Backlink data is not bought because the only proposal it could raise is one nobody here can execute — purchasing it would produce a queue of regrets, not a queue of work. A no-buy is not a claim that the data is worthless. It is a statement about what this system can turn into work.",
				closing: "Every number on this page is a constant in the code that runs the proposals, and the detector table above is generated from the same source. If one of them changes, this page changes in the same commit — otherwise the page is a claim rather than a description.",
				anchor_id: "roadmap"
		},
		{
				_type: "studio_engine_cta",
				_version: 1,
				_key: "studio-cta",
				eyebrow: "STILL READING?",
				title: "Ask us to show you the workspace.",
				body: "The proposal board, the evidence behind each card, and the score with its components are all part of what a client gets. If a competitor will not show you theirs, that is the answer.",
				button: "Start with a free audit"
		}
] as unknown as PageContentBlock[],
};

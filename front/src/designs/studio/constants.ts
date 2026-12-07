/**
 * The engine facts the method page publishes.
 *
 * The page's own rule, kept from the source site: *every figure here is a constant in the
 * engine, not a claim written for this page. If a threshold changes, this copy changes in the
 * same commit.* So the fourteen detectors, the thresholds, the scoring model and the worked
 * example live here, once, and the block components read them; only the prose around them is
 * editable content.
 *
 * Ported verbatim from the source site's `src/content/engine-model.ts` (the scorer lives in
 * the CrawlSEO repository, so this file cannot import it; the constants are pinned there by a
 * test). `LAB_COPY` is the scoring lab's own UI copy, English only.
 */

/** `VALUE_PER_MONTH_AT_CEILING` in `lib/funnel/scoring.ts`. */
export const VALUE_PER_MONTH_AT_CEILING = 400

/** `UNKNOWN_MONEY_FLOOR`: what an undeclared visitor value is worth, relatively. */
export const UNKNOWN_MONEY_FLOOR = 0.25

/** `ESTIMATED_VALUE_CONFIDENCE`: how much an estimate may move the score. */
export const ESTIMATED_VALUE_CONFIDENCE = 0.6

/** `INTENT_MULTIPLIER` in `lib/funnel/value.ts`. */
export const INTENT_MULTIPLIER = {
  transactional: 1,
  commercial: 0.9,
  local: 0.9,
  mixed: 0.55,
  informational: 0.2,
  unknown: 0.15,
} as const

export type Intent = keyof typeof INTENT_MULTIPLIER

/** `RELEVANCE_BY_SOURCE`: where the commercial judgement came from. */
export const RELEVANCE_BY_SOURCE = {
  knowledge: 1,
  cluster: 1,
  topic: 0.6,
  unknown: 0.25,
} as const

/** `LEG_COMPLETENESS_MULTIPLIER`: both evidence legs, one, or none. */
export const LEG_COMPLETENESS = {
  both: 1,
  why: 0.6,
  how: 0.6,
  none: 0.25,
} as const

/** `ASSUMED_WIN_PROBABILITY_CEILING`: a wholly assumed win chance cannot top this. */
export const ASSUMED_WIN_CEILING = 40

/** `ctrAtPosition`: the declared click-through curve, by average position. */
export function ctrAtPosition(position: number): number {
  if (position <= 1) return 0.28
  if (position <= 3) return 0.15
  if (position <= 5) return 0.08
  if (position <= 10) return 0.04
  if (position <= 20) return 0.015
  return 0.005
}

/** The band a row is held to when its demand cannot be sized. */
export const READINESS_CEILING = {
  needsInvestigationMeasured: 12,
  needsInvestigationUnmeasured: 6,
  unquantifiedMeasured: 18,
  unquantifiedUnmeasured: 10,
  researchBacklog: 4,
  inventedDemand: 3,
  technical: 14,
} as const

/** The monthly window a 28-day impression count is scaled to, as the engine does it. */
export const MONTH_DAYS = 30

export type ScoreInput = {
  monthlySearches: number
  impressions: number
  clicks: number
  windowDays: number
  currentPosition: number
  targetPosition: number
  basis: 'market' | 'observed'
  winChance: number
  businessValue: number
  relevance: keyof typeof RELEVANCE_BY_SOURCE
  intent: Intent
  value: 'declared' | 'estimated' | 'unknown'
  completeness: keyof typeof LEG_COMPLETENESS
  freshness: number
  stability: number
  measuredWinChance: boolean
}

export type ScoreBreakdown = {
  reachableImpressions: number
  currentCtr: number
  targetCtr: number
  incrementalClicks: number
  winChance: number
  businessValue: number
  relevance: number
  intentMultiplier: number
  moneyTerm: number
  valuePerMonth: number
  logTerm: number
  completeness: number
  freshness: number
  stability: number
  score: number
  capped: boolean
}

/** The score, computed the way the engine computes it (one pure function). */
export function score(input: ScoreInput): ScoreBreakdown {
  const monthlyFactor = MONTH_DAYS / Math.max(1, input.windowDays)
  const observedMonthly = input.impressions * monthlyFactor
  const reachableImpressions =
    input.basis === 'market' ? Math.max(input.monthlySearches, observedMonthly) : observedMonthly

  const currentCtr = input.impressions > 0 ? input.clicks / input.impressions : 0
  const targetCtr = ctrAtPosition(input.targetPosition)

  const targetClicks = reachableImpressions * targetCtr
  const earnedClicks = input.impressions * currentCtr * monthlyFactor
  const incrementalClicks = Math.max(0, targetClicks - earnedClicks)

  const relevance = RELEVANCE_BY_SOURCE[input.relevance]
  const intentMultiplier = INTENT_MULTIPLIER[input.intent]
  const moneyTerm =
    input.value === 'unknown'
      ? UNKNOWN_MONEY_FLOOR
      : input.value === 'estimated'
        ? ESTIMATED_VALUE_CONFIDENCE
        : 1

  const valuePerMonth =
    incrementalClicks * input.winChance * input.businessValue * relevance * intentMultiplier * moneyTerm
  const logTerm =
    valuePerMonth <= 0 ? 0 : Math.log10(1 + valuePerMonth) / Math.log10(1 + VALUE_PER_MONTH_AT_CEILING)

  const completeness = LEG_COMPLETENESS[input.completeness]
  const multiplier = completeness * Math.max(input.freshness, 0) * Math.max(input.stability, 0)
  const raw = logTerm * multiplier * 100

  const capped = !input.measuredWinChance
  const scoreValue = Math.max(0, Math.min(capped ? ASSUMED_WIN_CEILING : 100, Math.round(raw)))

  return {
    reachableImpressions,
    currentCtr,
    targetCtr,
    incrementalClicks,
    winChance: input.winChance,
    businessValue: input.businessValue,
    relevance,
    intentMultiplier,
    moneyTerm,
    valuePerMonth,
    logTerm,
    completeness,
    freshness: input.freshness,
    stability: input.stability,
    score: scoreValue,
    capped,
  }
}

/** The worked example the method page walks through. */
export const WORKED_EXAMPLE: ScoreInput = {
  monthlySearches: 690,
  impressions: 1240,
  clicks: 11,
  windowDays: 28,
  currentPosition: 14.2,
  targetPosition: 8,
  basis: 'market',
  winChance: 0.52,
  businessValue: 0.9,
  relevance: 'knowledge',
  intent: 'commercial',
  value: 'estimated',
  completeness: 'both',
  freshness: 0.91,
  stability: 0.8,
  measuredWinChance: true,
}

/** The observed inputs the worked example prints, in order. */
export const WORKED_INPUTS: { label: string; value: string }[] = [
  { label: 'Query', value: 'condos for sale in Puerto Morelos' },
  { label: 'Impressions in the window', value: '1,240 over 28 days' },
  { label: 'Clicks', value: '11' },
  { label: 'Average position', value: '14.2' },
  { label: 'Target position', value: '8' },
  { label: 'Measured searches a month', value: '690' },
]

/** The arithmetic the worked example walks, step by step. */
export const WORKED_STEPS: string[] = [
  'It reads the observed click-through rate: 11 clicks from 1,240 impressions is 0.89%.',
  'It takes the declared click-through for position 8, which is 4%.',
  'It scales the 28-day window to a month: 1,240 × (30 ÷ 28) ≈ 1,329 monthly impressions.',
  'It checks that against the market. At position 14 that impression count is censored by the rank, so the provider figure stands; the market is 690 a month, and the clicks already earned are subtracted. The estimate is the gap between them: ≈ 41 additional clicks a month.',
  'It converts that into money per month: 41 clicks × 0.52 chance of winning × 0.9 business value × 0.9 for commercial intent × 0.6 because the visitor value is estimated, not declared ≈ 10.5.',
  'It places that on a log scale with a declared ceiling of 400, then multiplies by completeness, freshness and stability: log₁₀(1 + 10.5) ÷ log₁₀(401) × 0.91 × 0.8 ≈ 0.30.',
  'The proposal scores 30 out of 100, and every one of those numbers is stored on the row and shown on the card.',
]

/** The result paragraph, tied to the numbers above. */
export const WORKED_RESULT =
  'A provider says 690 people search this a month. The engine does not multiply 690 by a click-through rate and present the answer as your upside: it subtracts the clicks the page already earns, then asks what one of the remaining visitors is worth. That two-step is the point. A raw click total rewards a site for already being big, and a raw search volume rewards a phrase for being popular; neither is a reason to write one page before another. The number that orders the board is what those clicks are worth to this business, damped by how much of that value is actually known — and the card prints which part is declared, which is estimated, and which nobody has told us.'

export type Detector = { code: string; name: string; fires: string; play: string }

/**
 * The fourteen detectors, exactly as the engine implements them. This table is the page's
 * argument: it is reference material, so it is a constant and not an editable field.
 */
export const DETECTORS: Detector[] = [
  {
    code: 'O1',
    name: 'A rank within reach',
    fires:
      'You rank 4–10 for a query that has measured demand — at least 10 searches a month, or at least 10 impressions in the window.',
    play: 'Strengthen the page and its internal links to close the last few positions.',
  },
  {
    code: 'O2',
    name: 'A rank the snippet is wasting',
    fires:
      'Either you rank 11–20 with at least 10 impressions and a click-through rate at or under 2%, or you already rank in the top ten and still earn less than half the clicks that position typically gets.',
    play: 'Rewrite the title and description, or check whether a result feature is taking the click.',
  },
  {
    code: 'O3',
    name: 'A subject competitors answer',
    fires:
      'A search result page shows competitors covering a subtopic, and your site has no page ranking for that query at all.',
    play: 'A new page or a new section, written against the subtopic.',
  },
  {
    code: 'O4',
    name: 'A citation an AI answer gives away',
    fires:
      'An AI answer was asked a question, cited a competitor, cited none of your pages — and your business knowledge has an answer to give.',
    play: 'An answer-shaped content update, then the question is asked again.',
  },
  {
    code: 'O5',
    name: 'A question never asked',
    fires: 'A question exists in your business knowledge but no AI surface has ever been evaluated with it.',
    play: 'Subscribe the question to the evaluation schedule. The cheapest rule here, and often the most revealing.',
  },
  {
    code: 'O6',
    name: 'A page that contradicts you',
    fires: 'Crawled page content disagrees with a confirmed business fact — the wrong address, service, price or region.',
    play: 'Correct the page directly, with a human confirming the change.',
  },
  {
    code: 'O7',
    name: 'A technical defect that matters',
    fires:
      'A crawl issue affects crawlability or the visitor, and either the page has recorded traffic or the same issue appears on at least 3 pages.',
    play: 'Fix it, then recrawl the page and confirm the issue is gone.',
  },
  {
    code: 'O8',
    name: 'Structured data that is missing',
    fires:
      'A page has no identity or product schema, so answer engines and rich results cannot read who the business is.',
    play: 'Write the schema from the confirmed business facts, not from a template guess.',
  },
  {
    code: 'O9',
    name: 'An authority gap',
    fires: 'At least 3 domains link to a competitor and not to you. Parked, not active — see below.',
    play: 'Link acquisition, which is the one action this system cannot take on its own.',
  },
  {
    code: 'O10',
    name: 'Two of your pages in one result set',
    fires:
      'Two or more of your pages each get at least 10 impressions for the same query, both inside the top 30.',
    play: 'Investigate before changing anything. Overlap is not proof of harm, and consolidation is not the default fix.',
  },
  {
    code: 'O11',
    name: 'A position that slipped',
    fires:
      'Average position fell by 3 or more places between two comparable windows, with at least 10 impressions in each.',
    play: 'Check the search results, competitors and page first. The detector reports the movement, never the cause.',
  },
  {
    code: 'O12',
    name: 'A slow revenue page',
    fires: 'Largest contentful paint exceeds 2.5 seconds on a page that carries commercial intent.',
    play: 'A performance fix, measured again after deployment.',
  },
  {
    code: 'O13',
    name: 'A real problem with no page',
    fires:
      'Market or customer research finds a question or complaint the site does not answer, validated against actual search demand.',
    play: 'New content, or a parked note when there is no demand to justify it.',
  },
  {
    code: 'O14',
    name: 'An offer you do not articulate',
    fires:
      'Research shows a competitor positioning an offer the market wants and your site never states it, or the reverse.',
    play: 'A positioning and content update, measured on conversion-relevant metrics.',
  },
]

/** The scoring lab's own copy (English): it names the model's inputs and readout. */
export const LAB_COPY = {
  title: 'Move the inputs, watch the score',
  note: 'This is the same function that produced the example above. Nothing here is a mock-up of the model — change a value and the number below is what the board would store.',
  inputs: 'What the engine knows',
  score: 'What it scores',
  demand: 'Searches a month',
  position: 'Where the page ranks',
  target: 'Where the play targets',
  intent: 'What the searcher wants',
  value: 'Visitor value',
  relevance: 'Business relevance',
  winChance: 'Chance of winning',
  completeness: 'Evidence legs',
  freshness: 'Evidence freshness',
  reset: 'Back to the example',
  tower: 'How the number is built',
  clicks: 'Clicks the play could add',
  money: 'Money per month, relative',
  log: 'On the declared log scale',
  factor: 'Completeness × freshness × stability',
  capped: 'Capped',
  cappedNote:
    'Every winnability input here is assumed rather than measured, so this row cannot reach the top band — it is capped at 40 and labelled. That is the engine refusing to present a guess as a fair fight.',
  valueLabels: { declared: 'Declared by you', estimated: 'Estimated from the page', unknown: 'Not declared' },
  intentLabels: {
    transactional: 'Transactional',
    commercial: 'Commercial',
    local: 'Local',
    mixed: 'Mixed',
    informational: 'Informational',
    unknown: 'Unknown',
  },
  relevanceLabels: {
    knowledge: 'A business fact',
    cluster: 'A rated topic',
    topic: 'A weak topic rating',
    unknown: 'Unknown',
  },
  completenessLabels: { both: 'Both', why: 'Why only', how: 'How only', neither: 'Neither' },
} as const

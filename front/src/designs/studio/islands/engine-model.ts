/**
 * The scoring model, as the engine page publishes it.
 *
 * The method page's whole argument is that its numbers are not marketing: every
 * figure it prints is a constant in the code that orders the board. That was
 * true of the prose and false of the presentation — the page described the
 * formula in words, and nothing checked the words against the code.
 *
 * So the constants and the arithmetic live here, once, and three things read
 * them: the copy that states them, the interactive lab that lets a visitor move
 * the inputs and watch the score move, and `tests/engine-model.test.mjs`, which
 * pins the numbers to the values `lib/funnel/scoring.ts` uses.
 *
 * ## What is copied, and how it is kept honest
 *
 * The scorer lives in the CrawlSEO repository, so this file cannot import it.
 * That is exactly the kind of distance a published method page drifts across,
 * which is why the copy carries the source commit in the footnote and the test
 * pins each constant with the line it came from. A constant that changes there
 * and not here fails a test in this repository, and the page is corrected in the
 * same commit — the rule the page itself states.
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
  /** Measured searches a month, from the provider. */
  monthlySearches: number
  /** Impressions actually observed in the window. */
  impressions: number
  clicks: number
  windowDays: number
  currentPosition: number
  targetPosition: number
  /**
   * Whether the market or the observed reach sizes the estimate.
   *
   * The engine prefers the provider figure when it clears the demand floor, and
   * otherwise scales what the site was actually shown. A page ranked past 20 is
   * shown for a sliver of its market, so a small impression count is a
   * consequence of the rank rather than evidence of a small opportunity.
   */
  basis: 'market' | 'observed'
  /** Geometric mean of the five winnability factors, 0–1. */
  winChance: number
  /** 0–1, from the business knowledge the demand was rated against. */
  businessValue: number
  relevance: keyof typeof RELEVANCE_BY_SOURCE
  intent: Intent
  /** `declared` counts in full, `estimated` is damped, `unknown` takes the floor. */
  value: 'declared' | 'estimated' | 'unknown'
  completeness: keyof typeof LEG_COMPLETENESS
  freshness: number
  stability: number
  /** False when every winnability input is assumed rather than measured. */
  measuredWinChance: boolean
}

export type ScoreBreakdown = {
  /** The impressions the estimate is sized on. */
  reachableImpressions: number
  currentCtr: number
  targetCtr: number
  /** Additional clicks a month the play could add, before any weighting. */
  incrementalClicks: number
  winChance: number
  businessValue: number
  relevance: number
  intentMultiplier: number
  moneyTerm: number
  /** The product before the log scale, in relative units. */
  valuePerMonth: number
  /** Where that product falls on the declared log scale, 0–1. */
  logTerm: number
  completeness: number
  freshness: number
  stability: number
  /** The published score, 0–100. */
  score: number
  /** True when the assumed-win ceiling is what actually decided the number. */
  capped: boolean
}

/**
 * The score, computed the way the engine computes it.
 *
 * Kept as one pure function so the lab and the worked example cannot disagree,
 * and so a test can assert the whole chain rather than one number at the end.
 */
export function score(input: ScoreInput): ScoreBreakdown {
  const monthlyFactor = MONTH_DAYS / Math.max(1, input.windowDays)
  const observedMonthly = input.impressions * monthlyFactor
  const reachableImpressions =
    input.basis === 'market' ? Math.max(input.monthlySearches, observedMonthly) : observedMonthly

  const currentCtr = input.impressions > 0 ? input.clicks / input.impressions : 0
  const targetCtr = ctrAtPosition(input.targetPosition)

  /**
   * Incremental clicks are the gap between the target curve and what the page
   * already earns, never the target alone: a page already banking the clicks of
   * its best position has no upside to be credited with.
   */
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

/**
 * The worked example the method page walks through.
 *
 * These are the numbers the page prints, so they are named here rather than
 * retyped in three languages. The visitor can move any of them in the lab and
 * watch the score follow, which is a better argument than a paragraph claiming
 * the number is computable.
 */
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

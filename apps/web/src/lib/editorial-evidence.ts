/**
 * Per-locale evidence completeness for a verified Editorial assessment.
 *
 * The aggregate evidence counts alone cannot prove that every requested locale was supported:
 * a clean aggregate can hide a missing locale breakdown, a swapped count, an unsupported
 * locale, or a locale filed under the wrong tag. This helper checks only that per-locale
 * breakdown and its agreement with the aggregate counts; the caller still checks the aggregate
 * status, outcome and artifact statuses separately.
 *
 * It accepts the unparsed `envelope.evidence` object and already-normalized wire locales
 * (lower-case BCP 47 tags). No value is coerced: strings that look like counts, numeric tags,
 * malformed containers and duplicate locale aliases are all rejected.
 */

export type EditorialEvidenceCounts = {
  supported?: number;
  unassessed?: number;
  unsupported?: number;
};

export type EditorialLocaleEvidenceSummary = EditorialEvidenceCounts & {
  locale: string;
};

export const EVIDENCE_BLOCK_REASONS = [
  "assessment_held",
  "evidence_partial",
  "evidence_unsupported",
  "evidence_unavailable",
  "evidence_status_unknown",
  "evidence_counts_unknown",
  "evidence_insufficient",
  "locale_evidence_incomplete",
  "outcome_incomplete",
  "artifact_not_verified",
  "evidence_not_supported",
] as const;

export type EditorialEvidenceBlockReason = (typeof EVIDENCE_BLOCK_REASONS)[number];

/** Safe persisted evidence summary: counts, requested locales, and a bounded reason code only. */
export type EditorialEvidenceSummary = {
  aggregate: EditorialEvidenceCounts;
  locales: EditorialLocaleEvidenceSummary[];
  assessmentReason?: EditorialEvidenceBlockReason;
};

const COUNT_FIELDS = ["supported", "unassessed", "unsupported"] as const;
const WIRE_LOCALE_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/;
const MAX_SUMMARY_LOCALES = 8;

function summaryLocaleTag(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!value || value !== value.trim() || value !== value.toLowerCase()) return null;
  return WIRE_LOCALE_TAG.test(value) ? value : null;
}

function safeCountsOf(value: unknown): EditorialEvidenceCounts {
  if (!isPlainObject(value)) return {};
  const counts: EditorialEvidenceCounts = {};
  for (const field of COUNT_FIELDS) {
    const count = value[field];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) counts[field] = count;
  }
  return counts;
}

/**
 * Extract only the safe evidence proof from an unparsed producer envelope evidence object. Counts
 * keep explicit zeros and leave missing/malformed counts absent. Locale keys are emitted only for
 * the requested normalized wire locales, in requested order; foreign keys, raw quotes, credentials,
 * producer status strings and every other field are dropped.
 */
export function summarizeEditorialEvidence(
  rawEvidence: unknown,
  requestedWireLocales: readonly string[],
): EditorialEvidenceSummary {
  const aggregate = isPlainObject(rawEvidence) ? safeCountsOf(rawEvidence) : {};
  const locales: EditorialLocaleEvidenceSummary[] = [];
  const requested = Array.isArray(requestedWireLocales) ? requestedWireLocales.slice(0, MAX_SUMMARY_LOCALES) : [];
  if (isPlainObject(rawEvidence) && isPlainObject(rawEvidence.locales)) {
    const rawLocales = rawEvidence.locales;
    const seen = new Set<string>();
    for (const value of requested) {
      const locale = summaryLocaleTag(value);
      if (!locale || seen.has(locale)) continue;
      seen.add(locale);
      if (!Object.prototype.hasOwnProperty.call(rawLocales, locale)) continue;
      locales.push({ locale, ...safeCountsOf(rawLocales[locale]) });
    }
  }
  return { aggregate, locales };
}

/**
 * Decode a stored evidence summary defensively. Invalid JSON becomes null; malformed counts become
 * absent; explicit zeros remain zeros; unknown reason codes and foreign/unbounded locale keys are
 * dropped. Passing the requested locales also filters anything outside that set.
 */
export function parseEditorialEvidenceSummary(
  value: unknown,
  allowedLocales?: readonly string[],
): EditorialEvidenceSummary | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    if (!value.trim()) return null;
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!isPlainObject(parsed)) return null;

  const aggregate = safeCountsOf(parsed.aggregate);
  const allowed = allowedLocales
    ? new Set(
        allowedLocales
          .slice(0, MAX_SUMMARY_LOCALES)
          .map((locale) => (typeof locale === "string" ? locale.trim().toLowerCase() : ""))
          .filter((locale) => WIRE_LOCALE_TAG.test(locale)),
      )
    : null;
  const locales: EditorialLocaleEvidenceSummary[] = [];
  if (Array.isArray(parsed.locales)) {
    const seen = new Set<string>();
    for (const entry of parsed.locales) {
      if (!isPlainObject(entry)) continue;
      const locale = summaryLocaleTag(entry.locale);
      if (!locale || seen.has(locale)) continue;
      if (allowed && !allowed.has(locale)) continue;
      seen.add(locale);
      locales.push({ locale, ...safeCountsOf(entry) });
      if (locales.length >= MAX_SUMMARY_LOCALES) break;
    }
  }
  const candidateReason = parsed.assessmentReason;
  const assessmentReason =
    typeof candidateReason === "string" && (EVIDENCE_BLOCK_REASONS as readonly string[]).includes(candidateReason)
      ? (candidateReason as EditorialEvidenceBlockReason)
      : undefined;
  return {
    aggregate,
    locales,
    ...(assessmentReason ? { assessmentReason } : {}),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** `needs_input` may be absent, but if present it must be an empty array — never malformed. */
function isEmptyNeedsInput(value: unknown): boolean {
  if (value === undefined) return true;
  return Array.isArray(value) && value.length === 0;
}

/**
 * Validate the requested locale set: nonempty, unique, and already in the lower-case wire form.
 * Aliases that differ only by case or whitespace are not coerced into one another; the second
 * duplicate is rejected.
 */
function requestedSetOf(value: unknown): Set<string> | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const requested = new Set<string>();
  for (const locale of value) {
    if (typeof locale !== "string") return null;
    if (!locale || locale !== locale.trim() || locale !== locale.toLowerCase()) return null;
    if (requested.has(locale)) return null;
    requested.add(locale);
  }
  return requested;
}

export function localeEvidenceMatches(
  rawEvidence: unknown,
  requestedWireLocales: readonly string[],
): boolean {
  const requested = requestedSetOf(requestedWireLocales);
  if (!requested) return false;
  if (!isPlainObject(rawEvidence)) return false;
  if (!isEmptyNeedsInput(rawEvidence.needs_input)) return false;

  const hasLocales =
    Object.prototype.hasOwnProperty.call(rawEvidence, "locales") && rawEvidence.locales !== undefined;
  if (!hasLocales) {
    // Older single-locale provider answers carried no per-locale breakdown. The caller enforces
    // the aggregate status and counts separately; a bilingual request without a breakdown is
    // never complete.
    return requested.size === 1;
  }

  const rawLocales = rawEvidence.locales;
  if (!isPlainObject(rawLocales)) return false;

  const keys = Reflect.ownKeys(rawLocales);
  if (keys.some((key) => typeof key !== "string")) return false;
  const localeKeys = keys as string[];
  if (localeKeys.length !== requested.size) return false;

  const seenAliases = new Set<string>();
  for (const key of localeKeys) {
    // The wire form is canonical lower-case without padding. Anything else is either a
    // malformed key or an alias of another key, never a match by coercion.
    if (!key || key !== key.trim() || key !== key.toLowerCase()) return false;
    if (seenAliases.has(key)) return false;
    seenAliases.add(key);
    if (!requested.has(key)) return false;
  }

  let totalSupported = 0;
  let totalUnassessed = 0;
  let totalUnsupported = 0;
  for (const key of localeKeys) {
    const locale = rawLocales[key];
    if (!isPlainObject(locale)) return false;
    if (locale.status !== "supported") return false;

    const supported = locale.supported;
    if (typeof supported !== "number" || !Number.isSafeInteger(supported) || supported <= 0) return false;
    if (locale.unassessed !== 0 || locale.unsupported !== 0) return false;
    if (!isEmptyNeedsInput(locale.needs_input)) return false;

    const nextSupported = totalSupported + supported;
    if (!Number.isSafeInteger(nextSupported)) return false;
    totalSupported = nextSupported;
  }

  const aggregateSupported = rawEvidence.supported;
  const aggregateUnassessed = rawEvidence.unassessed;
  const aggregateUnsupported = rawEvidence.unsupported;
  if (
    !isSafeCount(aggregateSupported)
    || !isSafeCount(aggregateUnassessed)
    || !isSafeCount(aggregateUnsupported)
  ) {
    return false;
  }
  if (aggregateSupported !== totalSupported) return false;
  if (aggregateUnassessed !== totalUnassessed) return false;
  if (aggregateUnsupported !== totalUnsupported) return false;

  return true;
}

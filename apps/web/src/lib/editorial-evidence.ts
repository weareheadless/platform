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

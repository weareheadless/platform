/**
 * Datetimes as the lanes write them.
 *
 * Editorial stores PostgreSQL timestamps (`2026-12-01T16:24:51.007562+00:00`) and the
 * newsletter stores Python ones; both carry microseconds, which `Date` parses but a strict
 * `.datetime()` rejects. Every source passes its timestamps through here so the contract sees
 * one shape, and an unparseable value is `null` rather than a crash.
 */
export function iso(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

/** For a source that cannot proceed without a real timestamp. */
export function isoOrNull(value: unknown): string | null {
  return iso(value);
}

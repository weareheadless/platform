/**
 * Exact operations and base versions of a held change, compared with what a review froze.
 *
 * A review whose stored operations or expectations differ from the pending change it is shown
 * beside would approve something the owner did not see. This module is pure so both the pending
 * apply path and the review/drawing paths compare them the same way.
 */
import { canonicalJson } from "./review-body";

/** The stable base shape stored in `site_reviews.bases_json`. */
export function expectedBases(calls: readonly unknown[]): { calls: unknown[] } {
  return {
    calls: calls.map((call) => {
      if (!call || typeof call !== "object") return null;
      const expect = (call as { expect?: unknown }).expect;
      return expect === undefined ? null : expect;
    }),
  };
}

function canonical(value: unknown): string | null {
  try {
    return canonicalJson(value ?? null);
  } catch {
    return null;
  }
}

/** Whether a stored review's calls and bases match the pending change's exact operations. */
export function reviewMatchesChange(
  review: { calls: unknown; bases: unknown },
  calls: readonly unknown[],
): boolean {
  const storedCalls = canonical(review.calls);
  const wantedCalls = canonical([...calls]);
  if (storedCalls === null || wantedCalls === null || storedCalls !== wantedCalls) return false;
  const storedBases = canonical(review.bases);
  const wantedBases = canonical(expectedBases(calls));
  return storedBases !== null && wantedBases !== null && storedBases === wantedBases;
}

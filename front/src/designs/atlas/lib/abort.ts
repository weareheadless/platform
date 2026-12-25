/**
 * Cancelled fetches are not failures.
 *
 * A fetch cancelled through an AbortSignal rejects with an AbortError in some engines and,
 * while the body is in flight, with a plain `TypeError: Failed to fetch` in others. Both are
 * deliberate cancellation when the signal is aborted, so callers stay silent and keep the
 * next request's answer. A failure without an aborted signal is a real one and still reaches
 * the caller's normal error path.
 */
export function isAbortedFetch(error: unknown, signal?: AbortSignal | null): boolean {
	if (signal?.aborted) return true;
	if (!error || typeof error !== "object") return false;
	const candidate = error as { name?: unknown; code?: unknown };
	return candidate.name === "AbortError" || candidate.code === 20 || candidate.code === "ABORT_ERR";
}

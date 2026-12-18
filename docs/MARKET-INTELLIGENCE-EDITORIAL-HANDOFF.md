# Platform market-intelligence → Editorial handoff (offline, opt-in)

This slice closes the contract gap between Platform's validated
`HttpMarketIntelligenceClient` (`apps/web/src/lib/market-intelligence.ts`, commit `df5d213`)
and Editorial's offline research commissioning adapter
(`src/editorial/providers/research_commissioning.py`, commit `c426966`). It adds no live
wiring, route, job, queue, migration, credential, model call or re-fetch.

## Contract: `platform-market-intelligence-handoff/1`

`HttpMarketIntelligenceClient.readCompletedRunForEditorial(expected)` performs the same single
validated two-GET read as `readCompletedRun(expected)` and additionally returns an in-memory
handoff only after Platform validation succeeds (or for an explicit validated missing-companion
404):

```ts
type MarketIntelligenceEditorialHandoff = {
  schemaVersion: "platform-market-intelligence-handoff/1";
  legacyResponse: { status: 200; body: unknown };   // original research-run/1 GET body
  companionResponse: { status: 200 | 404; body: unknown }; // original view=market-intelligence GET body
  envelopeDigest: string | null; // Platform canonical sha256 of validated companion; null only for 404 missing companion
};
```

The handoff contains no credentials, headers, profile, time, coverage, assignment id, model or
provider request data. `envelopeDigest` is computed by Platform with provider canonical JSON
after full validation (identity/assignment/profile, legacy-companion digest pairing, source refs
and hashes, finding IDs and investigative legacy-finding correspondence). It is never produced
for tampered, malformed, wrong-tenant or unavailable-for-other-reasons reads (`handoff: null`).
Editorial must still be given trusted profile/time/assignment context independently: in
particular `profile_id`, `profile_revision`, `profile_hash`, `as_of`, `context_expiry`,
`assignment_id`, `purpose`, `topic_identity` (and optionally caller-owned coverage).

A missing-companion 404 is accepted only when the response is the strict `error/1`
`NOT_FOUND` non-retryable envelope with the exact allowed keys and a bounded message string.
Malformed bodies, wrong codes, retryable errors, extra/secret-bearing keys and non-object
bodies are rejected as `market_intelligence_bad_response` with no handoff. Even a valid 404
message is not forwarded: the handoff carries a fixed safe message text so provider prose cannot
smuggle data across the boundary.

The existing public `readCompletedRun(expected)` result is unchanged and remains small: it does
not carry the original response bodies or handoff. Only the opt-in
`readCompletedRunForEditorial(expected)` exposes the pair.

## Invocation

```ts
const read = await client.readCompletedRunForEditorial(expectedAssignment);
if (read.handoff) {
  // JSON-boundary values for Editorial build_research_commissioning_input:
  //   legacy_response = read.handoff.legacyResponse
  //   companion_response = read.handoff.companionResponse
  //   expected_companion_digest = read.handoff.envelopeDigest
  // plus separately supplied trusted profile_id, profile_revision, profile_hash,
  // as_of, context_expiry, assignment_id, purpose, topic_identity.
}
```

For a missing companion, `read.state === "missing_companion"`, `read.result.code ===
"market_intelligence_missing"`, `envelopeDigest === null`, and Editorial maps the pair to its
`companion_missing` hold; it is never treated as `no_material_change`.

## Offline proof harness

`apps/web/tests/market-intelligence-editorial-handoff.test.ts` runs the actual TypeScript client
over an in-process fetch double (fixtures copied verbatim from evidence-provider `0708936`).
Standalone Platform handoff tests always run. Cross-repo tests are opt-in through the test-only
`EDITORIAL_CHECKOUT` environment variable pointing to a separate Editorial checkout; when it is
unset those cross-repo tests are skipped, when set to an invalid path they fail. The test-only
subprocess looks for `src/editorial/providers/research_commissioning.py` in that checkout and
sends the handoff JSON over stdio with `PYTHONPATH=src` and a minimal environment containing only
`PATH`, `PYTHONPATH`, `PYTHONDONTWRITEBYTECODE` and `PYTHONUTF8` (no inherited secrets). The
harness imports Editorial's real `build_research_commissioning_input`,
`validate_commission_inputs` and `build_reporting_packet` — nothing is copied and Platform
runtime imports no filesystem or process code. The harness blocks sockets; no network, writer,
storage or model call is made.

Run from `apps/web`:

```bash
# Standalone Platform handoff tests; cross-repo tests skipped when unset.
npx vitest run tests/market-intelligence-editorial-handoff.test.ts
# Cross-repo contract proof against a separate Editorial checkout.
EDITORIAL_CHECKOUT=<path-to-editorial-checkout> npx vitest run tests/market-intelligence-editorial-handoff.test.ts
```

Proven scenarios:

- `findings` → Editorial consideration inputs; `validate_commission_inputs` accepts the binding;
  real reporting-packet decision holds `needs_reporting` / `insufficient_independent_provenance`
  because the single cited source cannot satisfy the two-independent-root policy.
- `no_material_change` fresh → Editorial `skip` (`no_material_change`); expired context → Editorial
  `hold` (`context_expired`).
- `missing_companion` → Editorial `hold` (`companion_missing`) without legacy fallback;
  `needs_research` → Editorial `hold` (`needs_research`) with non-fact material preserved.
- Missing-companion 404 validation rejects malformed/secret-bearing extras, and valid 404
  messages are sanitized to fixed safe text for the handoff.
- Tampered provider input is rejected by Platform before any handoff; tampered handoff advice is
  rejected by Editorial with `envelope_digest_mismatch` against Platform's computed digest.
- Every handoff scenario makes only two provider GETs across both consumers; the Editorial
  consumer performs none.

## Limitations

- Not wired to any request, job, scheduler, Editorial service or publication path.
- Cross-repo tests run only when `EDITORIAL_CHECKOUT` is set to a separate Editorial checkout; no
  checkout path is embedded in source or documentation.
- The in-memory/JSON handoff is a test/adaptation boundary only; callers must supply trusted
  profile, time, assignment and coverage context independently, and must not persist credentials.
- Platform cannot detect a self-consistent companion edit made before authenticated readback; it
  validates pairing/consistency and computes the digest, while Editorial's independently supplied
  `expected_companion_digest` detects handoff tampering.
- Failure/skip/hold policy remains Editorial's; Platform hands off only validated read evidence.

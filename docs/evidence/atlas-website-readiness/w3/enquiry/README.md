# W3 controlled enquiry (brochure form) — local implementation and proof

Date: 2026-12-18. **Local only, uncommitted**; no deploy, upload, commit, spend, delegation or
third-party request. No Chromium was used. The running stack on `:4348` / `:4349` / `:4390` was
not restarted and no shared build cache was touched. Existing W1/W2 evidence, approved
standards and concurrent edits were preserved; this strand added new files only.

## What landed

| File | Purpose |
| --- | --- |
| `front/src/designs/atlas/components/EnquiryForm.astro` | One-field brochure enquiry component. Default `mode="no-send"`; test mode only with an allowlisted loopback endpoint; emits the submit button disabled until JS wires it, so no-JS cannot submit. Includes `data-brochure` + `form input[type=email]` for the existing Atlas check and injects the scoped CSS once. |
| `front/src/designs/atlas/lib/enquiry.ts` | Dependency-free copy (EN/ES), email validation mirroring the platform, endpoint allowlist/fail-closed guard, payload builder, bounded fetch with timeout, and `wireEnquiryForm` controller (single in-flight submission, stable `requestId` on retry, localized states/accessibility updates). |
| `front/src/designs/atlas/design-enquiry.css` | Scoped styling, every selector prefixed `html[data-design="atlas"] .ca-enquiry…`; Atlas tokens only, no `url()`/`@import`/external URL. |
| `scripts/verify-atlas-w3-enquiry.mjs` | Local no-Chromium harness: compiles/renders the actual `.astro` component through the Astro compiler/container, parses SSR with parse5, runs the real controller against a loopback sink, validates CSS with lightningcss, and writes report/transcript/SSR snapshots. |
| `scripts/fixtures/atlas-w3-enquiry-sink.mjs` | Strictly local `127.0.0.1` ephemeral in-memory sink. Follows the platform form intake contract; requires the test marker and `w3-test-` request id; allowlists reserved `example.test` addresses only; never delivers mail or calls any service. |
| `docs/evidence/atlas-website-readiness/w3/enquiry/` | This README plus `report.json`, `transcript.json`, `run.log` and `ssr/` snapshots. |

### Platform form contract reused

Read-only references reviewed: `/home/admin/headless-platform/site/src/pages/api/forms/[slug].ts`
and `/home/admin/headless-platform/site/src/lib/form-delivery.ts`. No platform file was edited.

- Endpoint: `POST /api/forms/<slug>` (same generic path reserved in `compose/main.mjs`; no legacy
  `/wh-events-v1` or `/api/helloada/forms/*` path in the component).
- JSON body keys are exactly `{ answers: { email }, requestId, website }`:
  - `answers` has only `email` (the brochure form asks only for email);
  - `requestId` is a string ≤100 chars carrying the explicit `w3-test-` test prefix;
  - `website` is the platform honeypot key (`HONEYPOT = "website"`);
  - no `turnstileToken` is invented because this form has no Turnstile widget. If one is added,
    the platform accepts `turnstileToken` as an optional string.
- No extra body fields can be sent: the platform route rejects unknown top-level or answer keys,
  so the explicit test marker travels in the `x-atlas-enquiry-test: atlas-w3-enquiry-test` header
  (and the request id prefix), not as body data.
- Responses mirror the platform: `202 { accepted: true, receiptId }`, `400` validation/honeypot,
  `404` unavailable, `429` rate-limit with `Retry-After`, `5xx` retryable; `GET` is `405` with
  `Allow: POST`; responses are `no-store` and `noindex`.
- Client validation strips control characters, trims, caps at 254 characters and uses the
  platform-style email pattern; malformed/empty input never requests.

### No-send default and test-only lock

- **Default (`mode="no-send"`):** renders localized title and note
  “Email delivery is not connected yet. Nothing is sent.” /
  “El envío por correo aún no está conectado. No se envía nada.”, no endpoint/marker attribute,
  no form `action`, submit button `disabled` in SSR, and the controller's no-send branch never
  calls `fetch`. A no-send press only shows the honest note and preserves the input.
- **`mode="test"`:** renders the visible test note
  “Test mode · local test sink only. No real request is sent.” /
  “Modo de prueba · solo receptor local de prueba. No se envía ninguna solicitud real.”,
  the loopback endpoint and marker. The controller re-checks the endpoint against the runtime
  page hostname and accepts only `http://127.0.0.1:<port>/api/forms/<slug>` (or a relative
  `/api/forms/<slug>` on a `127.0.0.1` / `::1` page). External hosts, `https`, `localhost`,
  credentials, queries, fragments, invalid ports/slugs and `no-send` all fail closed: controls
  disabled, localized config error, zero requests.
- **Sink:** binds `127.0.0.1` on an ephemeral port, in memory only; validates `Host`/`Origin`/
  `Referer` allowlist, test marker header, request-id prefix, honeypot, body/answer keys and the
  exact synthetic email allowlist. Non-allowlisted addresses get `422` and are not stored.
  No mail or network call is made by the sink; it closes before process exit.

### Accessibility

- `<h2>` localized title; `<label for>` tied to `input[type=email] name=email required
  inputmode=email autocomplete=email maxlength=254`; input `aria-describedby` points at the
  localized note; on error it also includes the status id and sets `aria-invalid="true"`.
- Status is `role="status" aria-live="polite" aria-atomic="true"`; pending sets `aria-busy="true"`
  on the form, disables the submit and swaps its label to localized “Sending…”; validation
  error moves focus to the email input; errors preserve the entered value; success clears the
  field and restores the button; 409 clears the pending id so the next submit recovers.
- Honeypot input `name=website` is off-screen, in `aria-hidden="true"`, `tabindex="-1"`,
  `autocomplete="off"`; no positive tabindex; two forms with distinct `id` props produce
  disjoint element ids.
- CSS provides 44 px minimum input/button height, 16 px mobile input font (no iOS zoom),
  `:focus-visible` rings, invalid/disabled styles, phone full-width submit at ≤560 px and
  `prefers-reduced-motion` transition removal.

## Checks run and results

```bash
node scripts/verify-atlas-w3-enquiry.mjs \
  --report docs/evidence/atlas-website-readiness/w3/enquiry/report.json \
  --transcript docs/evidence/atlas-website-readiness/w3/enquiry/transcript.json \
  --ssr-dir docs/evidence/atlas-website-readiness/w3/enquiry/ssr \
  > docs/evidence/atlas-website-readiness/w3/enquiry/run.log
```

**Result: 109/109 assertions passed, 0 failed; 19 local loopback requests, 0 external request
attempts; 22 transcript scenarios.** Full output in `run.log` / `report.json`; synthetic request
transcript in `transcript.json`; SSR fragments in `ssr/`.

Covered evidence:

- **SSR EN/ES no-send:** title/note/heading/label/placeholder/honeypot/noscript, no endpoint or
  marker, no action, disabled submit SSR, empty polite status, unique ids, one scoped `<style>`,
  `data-brochure` hook.
- **SSR test EN/ES:** visible test note, loopback endpoint + marker; no legacy/external URL.
- **Fail-closed:** external `https://example.com/...` omitted and disabled; relative endpoint on
  non-loopback page blocked at runtime; invalid ports/credentials/query/bad slug/`javascript:`
  rejected; no-send refuses an endpoint.
- **Validation EN/ES:** empty, malformed and >254-char emails fail with localized message,
  `aria-invalid`, extended `aria-describedby`, focus, no request.
- **Success EN/ES:** exactly one marked POST to `127.0.0.1` sink; body has only
  `answers.email` + `requestId` + `website: ""`; marker header/prefix present; `202` stored once;
  localized test success, input cleared, button/aria-busy restored.
- **Duplicate/in-flight handling:** two submit events + a direct submit while pending produce
  exactly one request; during flight button disabled/label “Sending…”/`aria-busy=true`; one
  stored submission.
- **Retry/recovery:** first `503` preserves email/button and pending id; second attempt reuses
  the same `requestId` and succeeds (`503,202`, one stored).
- **Lost-response idempotency:** sink stores then returns `503`; same-`requestId` retry returns
  the same receipt as a duplicate `202`; still one stored; UI reports `success-duplicate`.
- **Duplicate conflict:** same `requestId` with a different email returns `409`, stores nothing
  new, shows localized duplicate message, preserves input and clears pending id; next submit
  with a fresh id succeeds (`202,409,202`, two stored).
- **Rate limit:** third attempt over a 2-request window returns `429` + `Retry-After: 30`;
  localized message includes “30 seconds”; input preserved, button enabled, no third store.
- **Error classes:** filled honeypot → `400`, no store, localized rejected message; unknown form
  slug → `404`, localized unavailable message; persistent `500` stays retryable with same id and
  stores nothing; slow first response times out at 30 ms to retryable error and same-id retry
  recovers idempotently with one stored submission.
- **Sink contract probes:** GET `405` + `Allow: POST`, unknown slug `404`, missing/wrong marker
  `403`, non-allowlisted address `422`, missing `w3-test-` prefix `400`, extra body/answer key
  `400`, honeypot `400`, invalid JSON `400`, malformed email `400`; 0 submissions stored.
- **Privacy/scope:** every recorded request targeted the ephemeral `127.0.0.1` sink; only
  reserved `example.test` addresses; read-only platform source check confirms form keys and
  `HONEYPOT = "website"` match.

Note: the harness's idempotent dedupe/409 behaviour is implemented by the **test sink** to
exercise the client. The live platform route currently validates `requestId` shape only and
does not yet persist or dedupe it (see gap 2).

## Needed page-owner hooks (shared files deliberately untouched)

1. **Mount the component on listing detail:** in
   `front/src/designs/atlas/components/ListingView.astro`, import `EnquiryForm` and replace the
   existing `.ca-brochure` block (currently lines ~347–358, the inline `onsubmit="return false"`
   form that `design.css` line 473 hides with `display: none`) with:
   ```astro
   <EnquiryForm locale={locale} />
   ```
   This keeps the default no-send behaviour and the existing `[data-brochure] form input[type=email]`
   contract. If more than one form is ever rendered on a page, pass distinct `id` values.
2. **Optional CSS centralization:** the component injects `design-enquiry.css` once via
   `<style is:inline>` (same approach as `Explore.astro` importing `design-explore.css?raw`).
   If the owner prefers all design CSS in `design.css`, append `design-enquiry.css` there and
   remove the one raw import/style tag from `EnquiryForm.astro`; no selector changes are needed.
   The obsolete `.ca-brochure` hide/form rules in `design.css` can be removed with the old markup.
3. **Test-only preview wiring (never production):** local browser testing would need a test page
   or explicit temporary props `mode="test" endpoint="http://127.0.0.1:<port>/api/forms/atlas-brochure-test"`
   while the local sink is running. No production page should pass `mode="test"`; a future live
   destination is a separate approval and needs a platform `contact_forms` entry.

## Gaps / limits (not passed claims)

1. **Not mounted yet:** `EnquiryForm.astro` is not referenced by `ListingView.astro` because
   shared page files had concurrent edits; the running `:4348` listing preview still serves the
   old hidden `.ca-brochure` markup. The hook above is required to show it on the site.
2. **Platform idempotency gap:** `/api/forms/[slug]` accepts and validates `requestId` but does
   not store it or return the original receipt for a replay; it also does not reject a reused
   id with a different answer (`409` is a test-sink behaviour). Real duplicate-safe routing
   needs a platform change (store/dedupe `requestId`) before live use. Client double-submit
   suppression and same-id retry reuse are implemented and verified locally.
3. **No real destination:** no `contact_forms` definition/slug for Atlas exists on the platform,
   no mail/hub delivery is triggered, no Turnstile widget/token is configured, and this strand
   implements no live/production mode. Real lead routing needs separate approval and spend/account
   authority.
4. **No visual/browser pass:** without Chromium there is no screenshot, computed layout, pixel
   or real screen-reader pass; CSS was parsed/minified by lightningcss and static rules/selectors
   checked; DOM behavior was exercised with a fake DOM + real Node HTTP against the local sink.
   Phone 390 px visual check and real-device W4 acceptance remain separate gates.
5. **Stack untouched:** `:4348/:4349/:4390` were not restarted or modified; no shared build or
   deploy was run. The component was compiled/rendered in-process by the harness with the
   installed Astro compiler/container and the local ephemeral sink closed after the run.

No real lead, customer data, real address, third-party account or spend was involved.

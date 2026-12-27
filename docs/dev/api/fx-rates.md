# Daily exchange rates

Every hosted site inherits `FX → fx-rates` from `packages/sites/src/provision.ts`
(`b7284234`). A release of the shared Worker updates conversion for all bound sites.
No site identifier, key, flag or per-site deployment is needed.

## Convert at request time

In an Astro server route or a page rendered on demand, use the Cloudflare service binding:

```js
import { env } from "cloudflare:workers";

const url = "https://fx.weareheadless.com/v1/convert?from=USD&to=MXN&amount=45";
async function estimate() {
  try {
    const response = await env.FX.fetch(url);
    if (!response.ok) return null;
    const quote = await response.json();
    return quote.from === "USD" && quote.to === "MXN" && quote.amount === 45 &&
      Number.isFinite(quote.converted) && quote.converted > 0 ? quote : null;
  } catch {
    return null;
  }
}
```

Call `await estimate()` during the request. A local preview can lack the binding.
Browsers can use `fetch(url, { credentials: "omit" })` with the same URL. Public reads
allow CORS `*`, `GET`, `HEAD` and `OPTIONS`. Send no authorization or cookies.

`from` and `to` are required uppercase `USD`, `MXN`, `CAD` or `EUR`. `amount` defaults
to 1 and accepts a nonnegative decimal with 1–12 integer digits and optionally 1–6
fractional digits. Signs, exponents, duplicate parameters and extra parameters fail.
The rate is target units per source unit, computed from the same USD record for both
currencies. The result is a JSON number. Round for display at the call site.

Example `200` for `GET /v1/convert?from=USD&to=MXN&amount=45`:

```json
{
  "from": "USD", "to": "MXN", "amount": 45,
  "rate": 19.8627, "converted": 893.8215,
  "asOf": "2026-12-27", "fetchedAt": "2026-12-27T07:00:49.182Z",
  "source": "exchangerate-api", "sourceUpdated": "Sun, 27 Dec 2026 00:00:01 +0000",
  "fallback": false
}
```

`asOf` is the provider's UTC observation day. `fetchedAt` is the platform's fetch
time. `fallback` is true when a dated copy won, the observation predates today UTC,
or the legacy provider timestamp is missing (`sourceUpdated: null`, `asOf` then
uses the fetch day). Label an older estimate with its date. If a quote is unavailable,
keep the original amount visible and omit the conversion or clearly label a separate
estimate. Never present a fixed estimate as a provider quote.

## Rates, history and freshness

`GET /` and `GET /latest` keep the pipeline's existing JSON contract:

```json
{
  "last_updated": "2026-12-27T07:00:49.182Z", "base_code": "USD",
  "rates": { "MXN": 19.8627, "CAD": 1.4348, "EUR": 0.9344 },
  "source": "exchangerate-api", "source_updated": "Sun, 27 Dec 2026 00:00:01 +0000"
}
```

`GET /YYYY-MM-DD` reads only that UTC **fetch** day's record, even for older history.
Current reads compare `latest`, today's dated copy and up to three preceding UTC
keys. A dated copy can recover a missing, corrupt, unreadable or outdated `latest`.
Both timestamps must be at most 72 hours old when present. The newest valid
observation wins, then the later fetch, then `latest` on an exact tie.

Successful reads send `Cache-Control: public, max-age=N`, at most 900 seconds,
capped by UTC midnight and, for current reads, the 72-hour expiry. This is an HTTP
cache lifetime. A service binding reads the Worker directly. Every read uses KV;
only a refresh calls the provider. `HEAD` returns the same status and no body.

Errors send `Cache-Control: no-store` and JSON such as `{"error":"rates_unavailable"}`.

| HTTP | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_query`, `invalid_currency`, `invalid_amount`, `invalid_date` | Correct the request. |
| 404 | `not_found` | Unknown route or no record for the requested day. |
| 405 | `method_not_allowed` | Unsupported method on a read route. |
| 503 | `rates_unavailable` | No usable record, unavailable storage or unusable calculation. |

## Operations

The platform is the release owner. Use `fx-rates/wrangler.jsonc` and `fx-rates/src/`
in this repository for every update. Keep the existing KV namespace, Secrets Store
bindings `EXCHANGE_RATE_API_KEY` and `REFRESH_TOKEN`, and single cron `0 7 * * *`.
The pipeline's `FX_RATES_URL` is `https://fx.weareheadless.com` without a trailing slash.
The development hostname is reserved for development.

Cron validates the USD base, all three rates and provider timestamp, then writes
the dated key before `latest`. It rejects the event on failure. KV is eventually
consistent: avoid concurrent refreshes. The operator-only `POST /refresh` requires
`Authorization: Bearer <REFRESH_TOKEN>`. It returns the stored record on success,
403 `forbidden` on refusal or 503 `rates_unavailable` on failure. All responses on
that route disable caching and omit CORS.

Run `npm run test:fx` (including local workerd, KV and Secrets Store tests) and
`npx wrangler deploy --dry-run --config fx-rates/wrangler.jsonc` before release.
Record the active version, check the bindings, schedule and domain, then deploy
the approved commit with `npx wrangler deploy --config fx-rates/wrangler.jsonc`.
Verify `/latest`, history, conversion, a browser read, a rejected refresh and an
on-demand request from a disposable site build through the real `FX` binding.
Check the next daily record after 07:00 UTC.

For rollback use `npx wrangler rollback <previous-version> --config fx-rates/wrangler.jsonc`
and repeat the configuration and read checks. Rollback changes code; KV history
persists. Versions predating v1 lack conversion and CORS, so keep the unavailable
state in callers.

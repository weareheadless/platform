# Disposable owner conversation

Use Node 22.23.1 and the exact [fixture bytes](marketing-question-v1.json), including the
last newline. The adapter creates a fresh in-memory SQLite database for each call to
`openWah`. Keep the returned object for the whole conversation and close it in `finally`.
There is no owner contact, model call or publishing operation.

From the platform checkout:

```sh
node --test scripts/marketing-question*.test.mjs
```

From a trusted CrawlSEO checkout at `cc4e86aba0f3298d180a64f77fd6bdd8caedf7c8`
with its dependencies installed, set `PLATFORM` to the absolute platform checkout path:

```sh
node --import tsx scripts/marketing-question.ts "$PLATFORM/scripts/marketing-question-adapter.mjs" < docs/fixtures/marketing-question-v1.json
node --import tsx "$PLATFORM/scripts/marketing-question-roundtrip.mjs"
```

The second runner also works at `cdb84de546466fdb4fa4e300d9e7ddf7bd56fa18`.
It imports CrawlSEO code from the current directory. It submits requests from
the two saved specialist records, reads WAH events back into the CrawlSEO history store,
then returns the saved pending review references in reverse order and retries each.
The original conflicting input is sent to both sides; it never replaces the recorded E1.
The runner removes its temporary history directory on exit.

## Callable interface

```js
import { readFileSync } from "node:fs";
import { openWah } from "./scripts/marketing-question-adapter.mjs";

const bytes = readFileSync("docs/fixtures/marketing-question-v1.json");
const { scope, initial, events } = JSON.parse(bytes);
const wah = openWah(bytes);
try {
  const { id: question, ...fields } = initial.question;
  for (const { role, revision } of initial.requests) {
    wah.request(scope, role, {
      ...fields, question, revision, opportunityRevision: initial.opportunity.revision,
    });
  }
  const result = wah.answer(scope, "E1", events.E1);
  console.log(result, wah.snapshot().events.E1);
  // After CrawlSEO commits its projection, for each pending entry in team.reviews:
  // wah.recordReview(scope, entry);
} finally {
  wah.close();
}
```

`answer` takes the fixture's `capacity` field. Convert it to `value` for CrawlSEO's
`receiveFact`. A returned review includes `opportunity`, `revision`, `fact`,
`factRevision`, `event` and `state: "pending"`. `recordReview` returns `recorded` or
`replay`. A historical reference records which revision prompted the review; it cannot
change the current fact or authorize work. `snapshot()` reads the conversation,
recorded events, review references and totals from the same session.

This test covers the pinned synthetic exchange. Calls are synchronous and serialized.
It does not exercise remote authentication, production mappings, concurrent WAH writers,
owner UI, or the quality of a strategy recommendation.

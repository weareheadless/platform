# Disposable assignment and measurement proof

Use Node 22.23.1. From the platform checkout:

```sh
node --test scripts/marketing-plan*.test.mjs
node scripts/verify-marketing-preparation.mjs
node scripts/marketing-plan.mjs
```

The last command emits one JSON object on stdout. The callable equivalent is
`import { runPlanProof } from "./scripts/marketing-plan.mjs"`, then `runPlanProof()`.
Each call owns a fresh in-memory database. The separate preparation test uses a
temporary SQLite file so two worker threads can contend on independent connections.
The parent removes the directory after the workers exit.

`marketing-plan-gates.test.mjs` changes one field per fresh simulation. At both
claim and dispatch it checks the plan, recommendation, assignment revision, site,
destination, destination revision, draft, action and both permissions. A valid
control must still reach the expected state. The race test covers preparation;
the remaining checks use serialized operations.

From a trusted CrawlSEO checkout at `cc4e86aba0f3298d180a64f77fd6bdd8caedf7c8`
with dependencies installed, set `PLATFORM` to the absolute platform checkout path:

```sh
node --import tsx "$PLATFORM/scripts/verify-marketing-plan.mjs"
```

This imports `observe` from the current directory. The verifier supplies a minimal
synthetic decision for O1, previous revision 1 and proposal index 0. For a director
cycle test, use a cutoff before `evidence.approval.data.at`. Run follow-up at or
after `evidence.observation.data.after.end`.

## `marketing-plan/1`

The envelope carries `scope`, `now`, `plan`, `assignments`, `transitions`, `actual`,
`evidence` and `missingEvidence`. The article target must match the assignment ID,
opportunity and recommendation revision. The website failure and social proposal
are ineligible for follow-up. Both evidence alternatives describe the same article.
Use a fresh copy of the strategy history for each. Repeating one observation is
idempotent; submitting the other to that same history conflicts.

Expected `actual` for this fixture:

```json
{
  "planRevision": 2,
  "decisions": 1,
  "preparationGrants": 2,
  "preparations": 2,
  "preparationAttempts": 4,
  "jobsCreated": 2,
  "socialJobs": 0,
  "destinationEffects": 1,
  "verifiedDeliveries": 1,
  "followups": 1,
  "heldAssignments": 0
}
```

The two Jobs prepare drafts. `destinationEffects` counts writes accepted by the
fake destination, including the article whose response was lost. Recovery reads
the receipt without repeating that write. The website fails definitively, so it
does not count as held. Capacity holds are exercised in a separate test.

`qualifiedLeads` counts qualified booking requests in equal 28-day windows.
An absent measurement has a reason and a null difference. A numerical difference
does not establish causation. The receiving code trusts the simulated receipt.
This exercise does not test live producer integrations, external authentication,
real delivery, scheduled work or model judgement.

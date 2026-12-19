# Proposed SPEC amendment — content-job orchestration

Status: proposal for the SPEC owner (`docs/SPEC.md` says changes go through the lead session on
`/SEO`). `docs/SPEC.md` itself was not edited.

## Why an amendment is needed

`docs/SPEC.md` §1 locks "Getting data: Pull" and says the Worker never calls Editorial, Cicero or
the VPS databases. §2 repeats that the collector reads each lane's private record and §12 defers
one scheduler to phase 3. The content-jobs design moves *orchestration ownership* to the platform
while leaving *execution hosting* open. Implementing it without a named amendment would quietly
bypass a locked decision.

## Narrow amendment requested

Add one paragraph under §1 (or a new §1.1):

> **Content-job orchestration.** The platform may own the scheduling, claim, evidence pinning,
> generation tracking and delivery authorisation of content jobs for every tenant. Outbound calls
> to the evidence provider, Editorial and destination adapters are app-to-app calls made by an
> approved execution host, not by an owner's browser request. The first slice runs no such call:
> clients are injected interfaces and the only implementations are test doubles. Which host runs
> them — this Worker's queue, or an approved shared VPS runner with a lease and authenticated
> status reporting — is agreed at activation time. The lane repositories keep ownership of
> generation, rendering and sending; no lane code or database is edited by the platform. No
> schedule, paid call or publication is activated by this amendment; each remains a separate
> approval.

Add one cross-reference under §12 phase 3:

> The single scheduler may dispatch content jobs through the same claim/lease path described in
> §1.1. Observing a run is not permission to activate it.

## What the amendment does not change

- Pull-based ingestion and the collector stay as specified for lane observations.
- The platform still does not open the VPS SQLite databases.
- Lane-owned systems remain the owners of generation, rendering and sending.
- No per-tenant integration URL, token, enable flag or rollout list is introduced.
- Phase 3's "one scheduler" remains the target; this amendment only names orchestration ownership
  and leaves execution hosting to a separate decision.

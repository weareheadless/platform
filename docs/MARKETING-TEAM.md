# One marketing team: proposed handoff v1

[Architecture](ARCHITECTURE.md#one-marketing-team-per-business) sets the direction.
Agree the exchange and evidence on [platform #41](https://github.com/weareheadless/platform/issues/41)
before changing producers. These are proposed semantics, not deployed endpoints.

## Who decides what

The owner sets goals, constraints and priorities in one ongoing WAH conversation. Today,
Settings and chat use the same decisions. A specialist can ask a question, challenge the
current priority or suggest doing nothing. The director weighs the proposals against prior
commitments, capacity and evidence. CrawlSEO retains the reasoning, alternatives, objections
and revised recommendation. WAH links to that revision and records the owner's decision,
including a hold or rejection. Preserve earlier reasons and decisions.

For example, a copywriter finds demand for a service. The social media manager asks whether
there is room for new customers. The website specialist spots the same uncertainty in the
booking flow. WAH asks once. If the owner later says capacity has gone, hold affected work
and reconsider the objective. Do not silently replace an approved task with a different one.

## Exchange across the two systems

Use the existing authenticated app connection and verify the actor and mappings on each side.
Field names below describe the minimum information. Reuse existing identities and receipts.

| Record | Sender → receiver | Required evidence |
| --- | --- | --- |
| Context | WAH → intelligence | Contract version, event ID, business scope, context and accepted story revisions, current plan revision, goals, constraints, open commitments and relevant answer or withdrawal with source, actor and time. |
| Recommendation | Intelligence → WAH | Same scope and input revisions, stable opportunity ID and recommendation revision, originating roles, evidence references, rationale, alternatives, dependencies, proposed actions or hold, one success measure and observation window. |
| Decision and assignment | WAH → intelligence; WAH → Jobs for authorized work only | Expected plan revision, decision ID and new revision, recommendation reference, assignment ID, exact site or channel destination, action, locales, applicable brief or artifact revision, authorization reference, actor, validity and schedule occurrence where applicable. Send only what each recipient needs. |
| Result | Jobs → WAH → intelligence | Assignment and attempt IDs, original revisions and scope, state, time, reason, artifact reference, provider receipt, verification evidence and verified time where available. Later attach observation window, source, value or missing reason, and attribution limits. |

Resolve the business from the authenticated tenant and its authorized business record. Confirm
the site belongs to that business and the destination is mapped. A business-wide fact cannot
grant access to a sibling site. Reject absent, ambiguous or mismatched mappings. No fallback
to the first site. No new tenant flags, integration keys or independent execution service.

For [CrawlSEO #315](https://github.com/weareheadless/crawlseo/issues/315), carry the mapped
project, active site, opportunity and revision, shared question ID, unresolved fact ID and
revision, owner fact ID and revision when answered, and a stable retry ID. Deduplicate only
by explicit shared reference at the same business, project, target and revision. Similar
wording never merges requests. Add compatible reads first. Keep today's transactional
acceptance authoritative until a tested replacement can take over without a second writer.
Keep all requesting roles and dependent items. Save an answer once with provenance; a duplicate
event returns its original result. A changed payload under the same ID is a conflict. An older
reply requires reconciliation. Only confirmed or owner-supplied facts inform work. Emit one
reconsideration per affected recommendation and new fact revision. A missing answer holds
only dependent work.

Compare expected revisions before accepting a decision. When facts change, immediately hold
affected queued assignments, record why and require fresh authorization for changed scope.
Revalidate unaffected commitments against the new plan without duplicating them. Reject stale
recommendations, revoked authority and superseded artifacts at claim and again before dispatch.
Use one durable assignment identity per action, target, authorized revision and occurrence.
Retries keep that identity. Record a late result against its original attempt; never let it
settle a successor. Reconcile uncertain external writes by authoritative readback before any
further action. Preserve leases, grant consumption, signed callbacks, terminal winners and
rollback protections. A source restore alone cannot prove what is live.

Plan acceptance, permission to prepare, approval of an exact artifact, permission to deliver,
verified delivery and measured impact are separate facts. Require explicit owner confirmation
for publication or outreach. Preserve Editorial evidence and quality gates, Cicero controls,
and [rules 7–8](ARCHITECTURE.md#rules-this-architecture-enforces). The website specialist works
against the same live CMS; code review covers code only. Only verified deliveries start follow-up.
Report sparse or missing observations explicitly. A receipt alone establishes no causal lift.

## Disposable acceptance, in order

Use the [shared JSON fixture](fixtures/marketing-question-v1.json) for #42 and CrawlSEO
#315. Read `steps` in order. `event` names an immutable entry in `events`; repeated IDs
replay that exact entry. Only the conflict probe substitutes `replaceCapacity`. Each
`expect` is a cumulative checkpoint; `O1` counts reconsiderations. All events inherit `scope`
and use their map key as retry identity. `at` records authorship; step order records arrival.
The opportunity reference identifies the original
proposal; O1 remains dependent across both updates regardless of the recommendation.
S2 is a negative control, never a second binding. The fixture represents source revisions;
projection revisions are independently assigned. Post both implementations' evidence on
#41 before proceeding to #43.

1. **One question, one reconsideration per fact revision.** Use B1 with sites S1 and S2,
   control B2 with S3, fake identities and adapters, and a controlled clock. The copywriter
   and social manager need the same capacity fact. Assert one open question with both
   sources. Advance the clock; unrelated work and B2 continue. Deliver E1 once and replay
   twice. Assert one attributed, dated change to F1 revision 1 and one reconsideration
   (revision or hold). Inject E2, an unsolicited reversal. Assert a second reconsideration,
   retained history and zero permissions or sends. Preserve late E3 separately and reject
   changed E1. Plan revision 1 stands throughout.
   In separate controls cover known facts, unknown, dismissal, silence, similar but distinct
   questions, concurrent reviewers and retried handoff. Reject a foreign actor, wrong site,
   stale approval and stale recommendation. Never infer sibling scope. Test reversal after
   preparation permission in the separate #43 scenario.
2. **One objective, three possible actions.** Use one measure (qualified booking requests
   over 28 days). Authorize article and website preparation only. Retry concurrently; expect
   one preparation per authorized target, no social job and no outward action. Change a draft
   and reject its old approval. Simulate separate confirmation and delivery in a fake adapter.
   Lose a response, fail verification, recover by readback and verify the exact destination
   and artifact. Assert one effect, one follow-up, none for failed or held items. Return a
   synthetic observation and a missing-evidence control to the next review.

Run deterministic tests in both repos, then a real local exchange on disposable storage.
Record any later authorized, unedited intelligence evaluation separately from transport proof.
Post both tested commit IDs, commands, proof type, fixture and contract versions, expected versus observed counts,
decision and result transitions, remaining gaps and cleanup on #41. No live sends, model calls,
customer data or schedule changes. Simulations prove coordination only.

## Existing work and conflicts

- [#42](https://github.com/weareheadless/platform/issues/42) covers conversation and facts;
  [#43](https://github.com/weareheadless/platform/issues/43) covers the plan and assignment
  reconciliation. [#10](https://github.com/weareheadless/platform/issues/10) displays reasons;
  [#11](https://github.com/weareheadless/platform/issues/11) handles idempotent commands
  (its autonomous publishing option is superseded; confirm current destination and revision);
  [#13](https://github.com/weareheadless/platform/issues/13) covers artifact controls;
  [#16](https://github.com/weareheadless/platform/issues/16) verifies frontend delivery.
- [CrawlSEO #297](https://github.com/weareheadless/crawlseo/issues/297) owns investigation,
  opportunities, prioritization and measurement (#300–303). Preserve its recommendation
  order and provenance. The WAH plan records what the owner chose. The
  [SPEC lead confirmed](https://github.com/weareheadless/platform/issues/41#issuecomment-8208029972)
  the [§7.7 projection](SPEC.md#77-writing-the-owners-record-the-knowledge-document),
  §8.4a history and §8.6 Jobs boundaries. A direct owner request in chat permits preparation
  of that job alone. A Jobs schedule covers drafts only. Confirm the exact artifact, action
  and destination, including the revision the owner saw, before publication or outreach.
- Inventory WAH scheduled drafts, Jobs, chat requests, autopilot, CrawlSEO's direct writing
  lane, Editorial commissions, social-cycle timers and website triggers. For each, identify
  the owner, selection decision, authorization, cadence, target, in-flight work, deduplication
  and recovery path. Compare proposed assignments without dispatch. Before retiring overlap,
  prove parity and rollback on disposable data, reconcile outstanding writes and agree cutover
  with the producer owner. Keep research, monitoring and approved schedules running. A weekly
  reliability check measures execution of authorized work; it sets no production quota.

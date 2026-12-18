# Platform architecture sync — 2026-12-17

[Shared architecture handoff and branch map](https://github.com/weareheadless/evidence-provider/blob/feat/editorial-quality/docs/ARCHITECTURE-SYNC.md). Working branch only. The [platform SPEC](SPEC.md) remains authoritative. Review this slice from `ff74870`, not as a wholesale merge into `main`.

**Integration blocked:** do not apply this branch's 0059 migration. `feat/collection-entry-delivery` at `d2091a7` already has 0059 and 0060. Coordinate the next free number and integrate against that branch or its successor. Preserve the hosting-based EmDash/Wix destination registry, article metadata and redacted failure details when reconciling approval and delivery checks.

Platform owns business declarations, profile revision, async Jobs, approvals and delivery. The evidence provider owns shared market investigations. Editorial is one consumer. Owner feedback guides relevance, never proof. Preserve the same investigation for other consumers when Editorial skips.

On this branch, [Content Jobs](CONTENT-JOBS.md) scope research polling by tenant, retain evidence counts and recheck current Editorial outputs before approval and fresh delivery. Receipt reconciliation remains readable independently. Migration `0059_content_job_editorial_evidence.sql` is local. Offline web checks: 1,450 passed, one sandbox test skipped.

Still open: consume the provider's authenticated `market-intelligence/1` view, retain scoped run/finding references in actions, reconcile the separate feedback branch, and prove weekly pickup. A missing report is not “no change.” Do not infer editorial approval from research completion. Ship scoped polling before provider enforcement. Coordinate migration numbering and branch divergence before integration; no release is implied.

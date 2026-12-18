# Quality wire cross-service contract fixture export

One-time, byte-identical export of seven sanitized sample JSONs from the Editorial
producer contract fixtures. This directory is self-contained: tests read only these
copied files and never read the Editorial repository or any other service filesystem at
runtime.

## Source

- Repository: `/home/admin/.cache/opencode-tmp/opencode/quality-editorial`
- Commit: `aa80aeb9f964e4b2c0c65bacd3392b65ab26654f` (retention-projection fixtures;
  the five earlier samples were exported from `b3a5d5691f8f491944e8c74faa6f9e245924fa88`
  and are byte-identical at `aa80aeb`)
- Source directory: `tests/fixtures/quality_wire/`
- Excluded from the export: `evidence.json`, `manifest.json`
- Exported: 2026-12-17

## Files and SHA-256

| File | SHA-256 |
| --- | --- |
| `completed_verified_en.json` | `e8e4b6b8ad989df40fb8e9413fdf0c07ae148e1ae97b6a564353df2291eab12d` |
| `completed_verified_en_es_419.json` | `7d1a076db26810d077fd189ba773479ae7d8c8e39eb1b189d480062c69c73923` |
| `completed_with_gaps_partial_en.json` | `bc1b3de806ac5227a6f208006f8f5b196b1dab70b8cca7c2e44b44d95d18a831` |
| `held_needs_input.json` | `55e4709cd16520f815b7a3fde23d3ca5cac17c26943c3c77e09752735a50a1a9` |
| `unsupported_claims_held_en.json` | `2bd9e56ca6bca2496b7b85741422b9f1f49440bea7d430ea9006e1e2796b3a2e` |
| `ready_then_evidence_deleted_en.json` | `79a30cec3d7b0ae3bdbcdebd4baeb5580e03387995ec04ab2ea01e6621484794` |
| `published_history_then_evidence_deleted_en.json` | `5e788eac5145e95171f65f08c9ac675bc4159c5bdc5db3431e7761b6cbe67930` |

## Regeneration provenance

The source fixtures were generated offline from the real Editorial pipeline with the
deterministic `FakeWriter`, fixed clock `2026-12-17T12:00:00+00:00`, fixed ids and
network/paid-call guards. From the quality-editorial repository root:

```sh
PYTHONPATH=src python3 -m tests.test_quality_wire_contract --write
PYTHONPATH=src python3 -m pytest -q tests/test_quality_wire_contract.py
```

Each sample pairs the request `brief` with the served generation envelope
(`GET /v1/generations/{id}`) and per-locale artifact readback bodies
(`GET /v1/posts/{id}/artifact/{locale}`). The `manifest.json` contract notes state that
a held preserved draft (`unsupported_claims_held_en`) has an empty `content_hash` and
`artifact.evidence` while the post aggregate carries the unsupported count, and a held
post without an artifact (`held_needs_input`) has `delivery.state` pending, outcome
`needs_input`, and evidence status `none`.

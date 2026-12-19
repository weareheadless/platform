# Provider research API captures

These five JSON files are verbatim copies of the synthetic response captures in
`evidence-provider`, under `fixtures/research-api/`:

- `findings.json`, `no_material_change.json`, `needs_research.json`, `missing_companion.json`:
  copied from commit `0708936` (`Add synthetic research API response contract fixtures`);
- `findings_independent_provenance.json`: copied byte-identically from commit `37fc358`
  (`Add independent-provenance API fixture`).

Each companion body also carries the optional `searchDemand` field matching the
provider's strict shape. They are test data only. They are served by an in-process fetch double: no
network request, research start, POST or provider code is used. The captured
bodies are the provider's authenticated `GET /v1/research-runs/:id` legacy
`research-run/1` response and the explicit `view=market-intelligence` companion
response. Do not hand-edit them; regenerate and copy from the provider commit
instead.

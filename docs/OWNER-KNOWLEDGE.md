# The owner's context, published

The platform owns the owner's declarations. The business-knowledge document is
the projection the rest of the product reads, and `publishOwnerKnowledge` is the
only thing that writes it (`src/lib/owner-knowledge.ts`). This is the operator
side: what has to exist before a publication can land, and what was proven on a
disposable tenant.

## Two projections, one save

`syncProfile` pushes both halves of the same row, so they cannot disagree:

| Projection | Route | Shape |
|---|---|---|
| Site context (the SEO lane's own input) | `POST /api/internal/platform/sites/{siteId}/context` | flat, last write wins |
| Business knowledge (declared fact) | `POST /api/projects/knowledge` | revisioned, provenance, precondition, withdrawn list |

The second one is what Editorial and the research lane consume. Its identity is
`business_profiles.revision`, and only the publisher moves it: a save that
rewrites the same words is not a new revision.

The published fields are the exact correspondences in `FIELDS`
(`lib/owner-knowledge.ts`): `name→businessName`, `services→services`,
`market→market`, `brand_voice→voice`, `goals→conversionGoals`,
`language→audienceLanguages`, `facts→ownerStatements` and
`brandscript→brandscript`. `audience`, `topics` and `competitors` stay out until
there is a field that means them. `ownerStatements` carries the owner's own
statements as the proof pool; `brandscript` carries the story the owner accepted
in Settings under Business profile ("Your customers and story"). A brandscript
CrawlSEO drafted sits in the working knowledge document with non-owner
provenance; Settings shows it marked as a draft until the owner accepts it, and
acceptance saves it into the profile with owner provenance like any other
declared field. Clearing either field withdraws it on the next publication.

## What has to exist first

1. Exactly one `crawlseo_project` and one `crawlseo_site` binding for the
   customer. Zero or more than one is a refusal, never a "pick the first".
2. A `project_credentials` row for that project with `document:write` in its
   scopes. CrawlSEO issues the `cseo_` token at project registration and stores
   only its hash, so the plaintext is written down exactly once, here.
3. Records it: `POST /api/ops/project-credential` with `OPS_TOKEN`
   (`{projectId, workspaceId, token, scopes}`). The GET never returns the token.

**The origin system decides whether a write credential can exist at all.**
CrawlSEO's `registerProject` filters requested permissions by origin:
`helloada` may be granted `document:write`; every other origin is capped at
`project:read` + `document:read`. A project registered by any other system can
never publish the owner's context, by design.

That is also why no live tenant has a working write today: those projects were
registered with read-only permissions, so the publisher reports
`not-credentialed` and no fleet re-issue has happened. Issuing one is a decision,
not a missing step.

## The operator hook

`POST /api/ops/profile-sync` (`OPS_TOKEN`, `{customerId}`) runs the same
`syncProfile` the owner's save runs, and returns both outcomes. It exists for a
push that failed while CrawlSEO was unreachable, and for exactly this kind of
proof. A customer with no site bound fails the flat projection and still
publishes the knowledge document — the two are independent.

## The read route

`GET /api/internal/owner-context?tenantId=…&projectId=…`
(`Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>`) is how the evidence provider
composes a manifest without ever holding a `cseo_` token. One app-to-app token
for every tenant; the tenant and the project are parameters, not credentials.

- The project binding names the tenant. An unknown project and a project owned by
  another tenant are the same 404; more than one project or site bound is a 409.
- `declared` is the platform's record, each fact carrying the profile row as its
  provenance, and `withdrawn` is read from `published_json`. `profileHash` is a
  SHA-256 over the canonical declared map — the identity of the words, not of the
  row, so a save that rewrites the same words hashes the same.
- `document` is CrawlSEO's knowledge document, read with the project's credential
  and returned verbatim; `documentHash` pins the body that was returned. When the
  read cannot happen the document is null and `documentError` is one of
  `not_credentialed`, `unreachable` or `refused` — never the other end's body and
  never the token.

## Recorded: the round trip on a disposable tenant

`2026-12-08`, tenant `cust_disposable_intake`, project
`cmxfcvujg000moyz1sajxfhlx` (origin `helloada`, registered for this proof),
credential with `project:read`, `document:read`, `document:write`.

| Step | Result |
|---|---|
| First publish | `knowledge: published`, revision 1, document revision 1; six fields with `owner_input` / `owner_confirmed` / `originSystem: weareheadless` / `originRevision: 1` / `publicationUse: approved` |
| Clear `market`, publish again | revision 2, `published_json.withdrawn: ["market"]`, document revision 2. The merged document still carries the old `market` at `originRevision: 1` — the write cannot remove a field, which is exactly why the withdrawn list is read from the platform revision |
| Change `audience` only | `unchanged`, revision stays 2. `audience` has no corresponding document field, so nothing was published |

The disposable tenant is left in place for the later phases. What it does not
prove: a customer's own Settings save (same function, Clerk-authenticated
route), and a fleet re-issue of write credentials.

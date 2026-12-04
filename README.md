# weareheadless platform

One registry, one run ledger, one interface. The lanes (website, social, articles, newsletter)
keep running where they run; this app shows what they did and gives a customer their own view.

Read `docs/SPEC.md` before changing anything; `AGENTS.md` is the short version for agents.

## Layout

- `apps/web` — the interface (Next.js on Cloudflare through OpenNext) at `app.weareheadless.com`
- `collector/` — a read-only VPS service that reads each lane's own record and pushes runs here
- `packages/contracts` — the shapes both ends agree on (zod)
- `packages/prompt` — renders a CrawlSEO work brief into an agent prompt (pure, snapshot-tested)
- `migrations/`, `seed/` — D1 schema and the starting registry

## Local

```bash
npm install
npx wrangler d1 migrations apply headless-platform --local --persist-to apps/web/.wrangler/state
npx wrangler d1 execute headless-platform --local --persist-to apps/web/.wrangler/state --file=seed/customers.sql
cp .dev.vars.example .dev.vars        # fill in; never commit
npm run dev                           # http://localhost:3000
```

The dev server keeps its D1 under `apps/web/.wrangler/state`, so both `d1` commands above
must use `--persist-to` or the app will see an empty database.

Generate an operator password hash with
`node apps/web/scripts/hash-password.mjs 'a password of at least 16 characters'` and put it in
`OPERATOR_PASSWORD_HASH`.

## The collector

On the VPS, read-only, every five minutes: `systemd/headless-collector.{service,timer}`.
Environment in `/SOCIAL/configs/headless-collector.env`. It re-reads a 14-day lookback and
posts the same runs again; the ingest upserts on `(source, source_ref)`, so re-running is safe.

# Credentials

Step 3 of `ARCHITECTURE.md`. One registry, one home per class, one owner per credential, one
command to rotate it, one check that nothing sits anywhere else. Values never appear in this file,
in a repo, in a log or in argv; the registry names credentials and where they live.

## Homes

| Class | Home | Read by |
|---|---|---|
| Platform app-to-app tokens and signing keys used by Workers | Cloudflare Secrets Store (account `a56e5e6ad51b52baa84d4c88a26c2161`), bound per Worker | Workers only |
| Platform credentials used by host services (Editorial, CrawlSEO, collector, autopilot, Cicero) | `/srv/headless-platform/env/<service>.env`, root:admin 0640, one file per service, nothing else on the box | that service's unit (`EnvironmentFile=`) |
| AI provider keys | AI Gateway (stored keys, provider chain); host services hold one AI Gateway token, not provider keys | Editorial, sandbox `llm.internal`, dashboard |
| External accounts the operator uses (Cloudflare, GitHub, Clerk, Stripe, Google Cloud) | `/SOCIAL/configs/<vendor>.env`, admin 0600, listed in `host-credentials.yaml` | operator tooling and deploy scripts only |
| Tenant-issued credentials (Wix, Meta, per-site keys) | dashboard tenant store (`site_connections`, generalised; sealed AES-GCM with `SITE_TOKEN_KEY`) | reached through the gateway at runtime; never on a disk or in a container |
| Google GSC/GA4 grants | CrawlSEO `GoogleConnection` / `IntegrationGrant`, sealed with `CREDENTIAL_ENCRYPTION_KEY` | CrawlSEO |

The machine-readable registry is `ops/credentials.yaml`: per credential its name as each consumer
spells it, class, issuer, verifier, every home, every consumer, rotation method and owner. Anything
found by the leak check that is not in the registry is a finding.

## Rules

- One value, one name, one purpose. A value that serves two callers is two credentials.
- Dev and proof environments use their own values, never production ones.
- No credential in a tenant container, a tenant repo, a site working copy or a snapshot.
- Backups of credential files are not kept after the change they protect is verified.
- No command prints a credential file's lines: no grep/cat/head/sed on env or secret JSON files;
  read them in a script that outputs names and fingerprints only. Agent output reaches an AI
  provider, so a printed value is an exposed value and is rotated.
- Every credential file is 0600 (0640 to a service group), in a directory other users cannot list.

## Rotate

`bin/rotate <name>` reads the registry: mints the new value (or takes it from the issuer), writes
every home, restarts or redeploys every consumer in the registry's order, verifies each, then
revokes the old value. A credential with an external issuer (Clerk, Stripe, Google, Wix) gets a
runbook entry instead of automation where the issuer has no API for it.

## Leak check

`bin/credential-leak-check` (daily timer and before every release): fingerprints (sha256, first 8
hex) of every registry value, searched across the box (outside the homes), the repos, pm2 dumps,
logs and tenant disks; plus file modes and world-writable directories. Prints names and paths only;
exits non-zero on any finding.

## 2026-12-16 inventory: findings to clear

Exposure: credential files under `/SOCIAL/configs`, `/srv/content-platform/{mcp,reaiupdate}`,
`/FYE` and some root-owned backups were world-readable, and the box has two other password
accounts (`ftpuser`, `ftuser`) with shells while SSH allows passwords and root login. `/home/admin`
is 0750, so files under it were not reachable. auth.log (four weeks) shows SSH logins by `admin`
only and no FTP logins. Modes were fixed on 2026-12-16; exposed values are rotated in wave 2.
Host hardening (SSH, local accounts) is not done on this dev box; the production box gets it in
step 12.

Duplicates to split (one value, several names or callers):
- `INTERNAL_SERVICE_TOKEN` = `SITE_INTEL_INTERNAL_TOKEN` (Cicero → CrawlSEO brand; site-intel and
  social-cycle retired): new Cicero → CrawlSEO token; drop the alias.
- `APP_SECRET` = `NEXTAUTH_SECRET` = `AUTH_SECRET` (CrawlSEO; was shared with social-cycle-api):
  one name.
- `PLATFORM_INTERNAL_TOKEN`: the production value is also in dev files and five `hp-pipeline-*`
  worktrees; dev gets its own value; `wh-evidence` gets its own token.
- `PROVIDER_TOKEN`/`EVIDENCE_PROVIDER_TOKEN`: dashboard and Editorial share one; one each.
- Wix account-wide `WIX_API_KEY` used by Editorial, CrawlSEO blog, REAI and atelier: becomes
  per-site connections in the tenant store (step 4).
- `UNSPLASH_ACCESS_KEY` in four apps; Entrim key under three names; OpenAI/DeepSeek/OpenRouter keys
  repeated across MCP, FYE, REAI, Hermes, pm2: AI keys move behind AI Gateway, the rest get one
  owner each.
- Cicero Meta tokens are encrypted with a key derived from `CICERO_SESSION_SECRET`: give it
  `CICERO_TOKEN_ENCRYPTION_KEY` and re-seal (step 10 touches Cicero anyway; done here).

Out of place:
- Susi's Wix credentials in `preview.env`, her site working copy and old revision directories;
  host copies of the retired local workspace (`instances/platform/data/websites/*/agent-opencode`
  holds provider credential rows).
- pm2 dump carries full app environments; Wrangler debug logs carry an old Wix token.
- Cicero's repo working tree `.env` (`OPENROUTER_API`, Canva).
- CrawlSEO agent worktrees under `/SEO/.agent-worktrees` with full production env.
- Rotation and 2b backup files in `/home/admin/.cache/opencode-tmp/opencode/`.
- `POSTGRES_PASSWORD` is 8 characters.
- `/SEO/.env.local` is a stale full copy of CrawlSEO's env (old Editorial and platform tokens). A
  release staged from it on 2026-12-17 ran with stale tokens until its env was replaced by the
  previous release's. Releases are staged only from the previous release's `.env`; the file is
  retired with the move off the box.

Retire (consumer gone): legacy site-agent env and backups, `legacy/preview` tenant envs, Ada
(`/etc/ada`), site-intel env, social-cycle-api env, OceanicVibes/Atelier site-agent configs,
`HELLOADA_*` host credentials, `HELLOADA_PROVISIONING_TOKEN` with the 7 legacy CrawlSEO routes,
`ada-cloudflare-dns.env` typo key, `helloada-resend.env`, `/home/admin/tmp/.env` (legacy GitHub
PAT: revoke at GitHub), `/home/admin/secrets/crawlseo-ops014-token`, disposable/proof dev vars.
The `helloada*` Workers and their secrets go with step 5.

Out of scope (stays on its box, its own registry entry, no platform consumer): REAI pipeline and
MCP credentials, FYE, operator tooling (OpenCode, OpenChamber, Hermes, Cline, gcloud). They still
get 0600 and the leak check.

## Status
- 2026-12-16 wave 1 done: registry, leak check and `bin/rotate` (branch `feat/credential-registry`,
  worktree `/home/admin/hp-credential-registry`); CrawlSEO HelloAda routes and token removed
  (release b3f3f49).
- 2026-12-16 wave 2 done for platform-issued credentials: own tokens for collector, Evidence and
  Cicero into CrawlSEO and for dashboard and Editorial into Evidence; CrawlSEO `AUTH_SECRET` single
  name; Cicero `CICERO_TOKEN_ENCRYPTION_KEY` with Meta tokens re-sealed; all Editorial actor tokens
  rotated after a transcript exposure (`editorial-local` retired); gateway assertion token rotated;
  tenant assertion key rotated (`ta-2026-12-16` → `-b`, previous published as public key only).
  Open: `INTERNAL_SERVICE_TOKEN` (CrawlSEO → Cicero social, step 10); issuer-held keys (Clerk,
  Stripe, OpenRouter, DeepSeek, Wix, Unsplash) rotate once, when they move home in wave 3; the
  dashboard should accept a public-only previous JWK instead of a placeholder `d`.

## Waves

1. Registry, leak check, rotate framework; retire dead credentials (revoke at issuer, delete
   files); remove the 7 CrawlSEO legacy routes and `HELLOADA_PROVISIONING_TOKEN`.
2. Split duplicates and rotate everything that was world-readable or duplicated, service by
   service, each verified live. Includes the tenant assertion key rotation drill.
3. Secrets Store for Worker platform credentials; AI Gateway for provider keys.
4. Tenant store generalised; Susi's Wix credentials move into it and off every disk (finishes in
   step 4 with the connect flow).

Done when the leak check is clean on the box, every registry credential has been rotated once
with its command, and no service reads a credential from anywhere but its home.

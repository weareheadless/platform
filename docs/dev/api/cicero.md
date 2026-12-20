# Cicero social API

Cicero is the social renderer at `/srv/headless-platform/apps/cicero`. It designs a post, renders
it with Chromium, and hands the artifact back to CrawlSEO. It is not a public site: the service
runs on loopback `127.0.0.1:8101` and nothing proxies a public path to it
(`apps/cicero/deploy/README.md:9`). CrawlSEO reaches it at `CICERO_URL`.

## Routes

Health and the two routers (`main.py:25`, `:29`):

| Method | Path | Behaviour | Handler |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Liveness | `web/app/main.py:25` |
| `POST` | `/v1/social/formats` | Design formats for a post | `web/app/social_api.py:692` |
| `POST` | `/v1/social/renders` | Render a design | `web/app/social_api.py:724` |
| `POST` | `/v1/social/posts` | Start a social post; `202` | `web/app/social_api.py:1339` |
| `GET` | `/v1/social/posts/:render_id` | One post render | `web/app/social_api.py:1372` |
| `POST` | `/v1/social/reels` | Start a reel; `202` | `web/app/social_api.py:1383` |
| `GET` | `/v1/social/reels/:render_id` | One reel | `web/app/social_api.py:1407` |
| `POST` | `/v1/social/carousels` | Start a carousel; `202` | `web/app/social_api.py:1422` |
| `GET` | `/v1/social/carousels/:render_id` | One carousel | `web/app/social_api.py:1443` |
| `GET` | `/v1/social/renders` | List renders | `web/app/social_api.py:1458` |
| `POST` | `/v1/social/publications` | Publish a rendered artifact | `web/app/social_api.py:1505` |
| `GET` | `/v1/social/making/photos` | Source photos for the making-of view | `web/app/social_making.py:42` |
| `GET` | `/v1/social/making/photo/:name` | One photo | `web/app/social_making.py:48` |
| `POST` | `/v1/social/making/frames` | Frames for a reel | `web/app/social_making.py:63` |
| `POST` | `/v1/social/making/reel` | Making-of reel; `202` | `web/app/social_making.py:78` |

## Authentication

CrawlSEO calls the social API with the inbound `INTERNAL_SERVICE_TOKEN` plus the site id in
`X-Crawlseo-Site-Id` (`require_internal_site`, `web/app/social_api.py:86`). The expected token is
resolved by `_deployment_token` (`web/app/social_api.py:78`); an unknown caller is refused before
any render starts. The tenant is the header's site id, not a credential: one secret per
direction, for every tenant.

## What it reads

Cicero no longer keeps a brand copy. It reads the site's brand from CrawlSEO at
`CICERO_CRAWLSEO_URL`, authenticating with `CICERO_BRAND_TOKEN` (the route is
[`/api/internal/sites/:siteId/brand`](crawlseo.md)). The old `brand.json` copy was empty while the
real logo existed, so posts shipped without it; one read of the live record replaced it
(`deploy/README.md:15`).

`CICERO_DESIGN_MODEL` names the model that draws the cover — the one call where a stronger model
earns its price. The render itself is a Chromium screenshot, so the host needs Playwright's
Chromium and the brand fonts installed (`deploy/README.md:11`).

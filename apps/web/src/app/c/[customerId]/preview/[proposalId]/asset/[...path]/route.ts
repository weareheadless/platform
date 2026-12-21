import { readChange } from "@/lib/change-view";
import { db } from "@/lib/db";
import { assetType, proxied } from "@/lib/preview-assets";
import { readSiteAgent } from "@/lib/site-agent-api";
import { linkedReview, reviewRefForChange, type SiteReview } from "@/lib/site-reviews";
import { readSiteById } from "@/lib/sites";

/**
 * The site's own files, through our origin, so the preview is the site and not a facsimile.
 *
 * The framed document has an opaque origin (`sandbox="allow-scripts"`), which is cross-origin to
 * everything: an opaque origin is refused a font without CORS, so her self-hosted faces fell back
 * to another family and the owner read that as "she changed the font". This route answers with
 * `Access-Control-Allow-Origin: *` and keeps the site's directory structure, so both the page's
 * references and a stylesheet's relative `url()`s land here.
 *
 * Two lanes, matching the frame's:
 *
 * - **A prepared revision**: the file is fetched from the workspace's own preview of that revision
 *   — the site's source served by the site's own runtime, on loopback, with the workspace's
 *   credential held here and never in the browser. Its paths are not a production build's, so the
 *   bound is the one that matters: nothing that escapes this change, an authority or the size cap.
 * - **The approximation**: the file is fetched from the live site, where only what a page is built
 *   from is proxied by extension.
 *
 * It carries no session either way: a sandboxed document makes its subresource requests without
 * cookies, so a session check would 404 every asset.
 */
const CAP = 8 * 1024 * 1024;

/** The browser's own query, without our exact-review parameter, forwarded upstream unchanged. */
function withoutReviewQuery(search: string): string {
  const pairs = search
    .replace(/^\?/, "")
    .split("&")
    .filter((pair) => {
      if (!pair) return false;
      /* The route reads `r` through URLSearchParams, which decodes the key; compare the decoded
         key so a percent-encoded spelling (`%72=`) cannot smuggle the review id upstream. */
      const rawKey = pair.split("=")[0]!;
      let key = rawKey;
      try {
        key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      } catch {
        // A malformed escape is not the review parameter; forward it untouched.
      }
      return key !== "r";
    })
    /* Next serializes a valueless flag as `key=`: `?astro&type=script&index=0&lang.ts` reaches
       this route as `?astro=&type=script&index=0&lang.ts=`, and Vite keys TypeScript stripping on
       the module id ending in `.ts`, so a trailing `=` leaves an Astro script untransformed.
       Put valueless flags back in the form the dev server emitted (a pair with one `=` and an
       empty value; a value that itself ends in `=` still has an earlier `=` and is left alone). */
    .map((pair) => (/^[^=]+=$/.test(pair) ? pair.slice(0, -1) : pair));
  return pairs.length ? `?${pairs.join("&")}` : "";
}

export async function GET(request: Request, { params }: { params: Promise<{ customerId: string; proposalId: string; path: string[] }> }) {
  const { customerId, proposalId, path } = await params;
  const rest = (path ?? []).join("/");
  if (!rest) return new Response("Not found", { status: 404 });
  const requestUrl = new URL(request.url);
  const askedReviewId = requestUrl.searchParams.get("r")?.trim() || null;

  const database = await db();
  const change = await readChange(database, proposalId);
  if (!change || change.customerId !== customerId) return new Response("Not found", { status: 404 });
  const site = await readSiteById(database, change.siteId);
  if (!site || site.customer_id !== customerId) return new Response("Not found", { status: 404 });

  /* A request naming a review loads that exact row and verifies it belongs to this customer,
     site and change/proposal before any workspace or live fetch. Wrong ids are 404; superseded
     and failed reviews are 409 — none falls back to a dynamic newest-row lookup. */
  let storedReview: SiteReview | null = null;
  if (askedReviewId) {
    storedReview = await linkedReview(database, askedReviewId, {
      siteId: site.id,
      customerId,
      ...(change.kind === "code"
        ? { proposalId: change.id, identity: change.revision?.identity ?? null }
        : { changeId: change.id }),
    });
    if (!storedReview) return new Response("Not found", { status: 404 });
    if (storedReview.status === "superseded") return new Response("This review has been replaced by a newer change.", { status: 409 });
    if (storedReview.status === "failed") return new Response("This preview could not be prepared.", { status: 409 });
    if (change.kind === "pending" && !storedReview.source?.identity) {
      return new Response("This preview could not be prepared.", { status: 409 });
    }
  } else {
    /* A reviewed revision's files are immutable, so a request with no review id cannot fall back
       to the newest row or to the proposal's revision identity. Legacy changes with no stored
       review keep their old route, including a legacy hosted site's "not prepared" answer. */
    const existing = await reviewRefForChange(database, site.id, {
      ...(change.kind === "code"
        ? { proposalId: change.id, identity: change.revision?.identity ?? null }
        : { changeId: change.id }),
    });
    if (existing) {
      return new Response("This review must be named exactly for its assets.", { status: 409 });
    }
    if (change.kind === "pending" && site.provider !== "wix" && site.code_repo) {
      return new Response("This preview has not been prepared.", { status: 409 });
    }
  }

  /* Assets are revision files, independent of the content digest. Preserve query parameters only
     so existing asset URLs keep working; `c` never selects or rewrites an asset. */
  const asked = withoutReviewQuery(requestUrl.search);
  const revisionIdentity = storedReview?.source?.identity ?? (change.kind === "code" ? (change.revision?.identity ?? null) : null);

  if (storedReview && !revisionIdentity) {
    return new Response("This preview could not be prepared.", { status: 409 });
  }

  /* A review's own files are served natively from its review host, never proxied from the
     workspace's live dev server through this origin. */
  if (revisionIdentity) {
    return new Response("This review is served from its own host.", { status: 409 });
  }

  if (!proxied(rest)) return new Response("Not found", { status: 404 });
  const target = `${site.url.replace(/\/+$/, "")}/${rest.replace(/^\/+/, "")}${asked}`;
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      headers: { "user-agent": "WeAreHeadless/preview" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
  } catch {
    return new Response("The site could not be reached", { status: 502 });
  }
  if (!upstream.ok) return new Response("Not found", { status: 404 });
  return passThrough(upstream, rest);
}

/**
 * The file, bounded, CORS-open, never sniffed into something else.
 *
 * The live approximation keeps the extension heuristic, where a host is what answers, and its
 * bytes are passed through untouched: a review's own build is served natively from its own host.
 */
async function passThrough(upstream: Response, rest: string): Promise<Response> {
  const length = Number(upstream.headers.get("content-length") ?? "0");
  if (length > CAP) return new Response("That file is too large to preview", { status: 413 });

  const upstreamType = upstream.headers.get("content-type");
  const type = assetType(rest) || upstreamType || "application/octet-stream";
  const body = await upstream.arrayBuffer();
  if (body.byteLength > CAP) return new Response("That file is too large to preview", { status: 413 });

  return new Response(body, {
    headers: {
      "content-type": type,
      // The whole point: an opaque origin is allowed to read it.
      "access-control-allow-origin": "*",
      "cache-control": "private, max-age=300",
      // A proxied file is still a customer's file: it must never be sniffed into something else.
      "x-content-type-options": "nosniff",
    },
  });
}

import { readChange } from "@/lib/change-view";
import { drawable, patchPage } from "@/lib/code-preview";
import type { D1Database } from "@/lib/d1";
import { assetPrefix, rewriteMounted } from "@/lib/preview-assets";
import { db } from "@/lib/db";
import { frameAllowed } from "@/lib/preview-frame-token";
import { readSiteAgent } from "@/lib/site-agent-api";
import { linkedReview, restoreReviewContent, type SiteReview } from "@/lib/site-reviews";
import { splitRoute } from "@/lib/preview-route";
import { readSiteById, type SiteRow } from "@/lib/sites";
import { APPROXIMATION_LABEL, type PreviewRevision } from "@/lib/preview-revision";

/**
 * The design window's document, on its own, for the frame in the editor.
 *
 * Two lanes, and the window says which one it is in.
 *
 * **A prepared revision.** The workspace prepares the site's own repository as one immutable
 * revision and serves it from the site's own runtime; this route fetches that revision's own
 * document — the real page, not our page around it — and re-serves it under this change's asset
 * proxy, so its CSS, scripts, fonts and CMS blocks arrive as the site serves them. The revision
 * identity is carried in the response header *and* in the document the workspace wrote, so the
 * owner's window and a picture the assistant took of the same URL name one revision instead of two
 * that are assumed to agree.
 *
 * **The labelled approximation.** A change with no revision (an older row, a content change, a
 * workspace that cannot be reached) is drawn the old way: the live page with the change's words and
 * CSS applied. It is marked as an approximation in the document, in its own words, and it is never
 * verified and never publish-ready. When nothing of the change lands on the page, this says it
 * cannot be drawn rather than showing the live page under a Preview flag.
 */

/**
 * What the frame shows when the change cannot be drawn on the page as it is served: not the live
 * page pretending to be a preview, but a plain statement and where to see the change itself.
 */
function undrawable(title: string): string {
  const safe = title.replace(/[<>&]/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[char] ?? char).slice(0, 300);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f13;color:#d5dde5;font:15px/1.6 ui-sans-serif,system-ui,sans-serif}
  .n{max-width:46ch;padding:2rem;display:grid;gap:.6rem}
  b{font-weight:600;color:#fff} p{margin:0;color:#93a1ad;font-size:.9rem}
  </style></head><body><div class="n"><b>This change cannot be drawn on the page as it is served today.</b>
  <p>${safe}</p>
  <p>The words it replaces are not on the live page in that form, so there is nothing honest to draw. The change itself is on the page you came from.</p>
  </div></body></html>`;
}

/** What the frame shows when a newer freeze has replaced the review it was asked for. */
function replacedDocument(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f13;color:#d5dde5;font:15px/1.6 ui-sans-serif,system-ui,sans-serif}
  .n{max-width:46ch;padding:2rem;display:grid;gap:.6rem}
  b{font-weight:600;color:#fff} p{margin:0;color:#93a1ad;font-size:.9rem}
  </style></head><body><div class="n"><b>This review has been replaced by a newer change.</b>
  <p>Reload the workspace to see what is waiting now.</p>
  </div></body></html>`;
}

/** The frame shows when the named review is failed or a hosted pending change has no review. */
function failedDocument(message: string): string {
  const safe = message.replace(/[<>&]/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[char] ?? char).slice(0, 300);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f13;color:#d5dde5;font:15px/1.6 ui-sans-serif,system-ui,sans-serif}
  .n{max-width:46ch;padding:2rem;display:grid;gap:.6rem}
  b{font-weight:600;color:#fff} p{margin:0;color:#93a1ad;font-size:.9rem}
  </style></head><body><div class="n"><b>This preview could not be prepared.</b>
  <p>${safe}</p>
  <p>Ask for the change again and it will be drawn from what is there now.</p>
  </div></body></html>`;
}

/** The one note style both lanes use, so "this is an approximation" cannot be missed. */
function noteStyle(id: string, text: string): string {
  const safe = text.replace(/[<>&"]/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[char] ?? char);
  return (
    `<div id="${id}" role="status" style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;` +
    "font:14px/1.5 ui-sans-serif,system-ui,sans-serif;background:#1b242c;color:#f2f6f9;padding:10px 14px\">" +
    `${safe}</div>`
  );
}

function withNote(html: string, note: string): string {
  const element = noteStyle("preview-note", note);
  return /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, (tag) => `${element}${tag}`) : `${html}${element}`;
}

/**
 * What the frame shows while the tenant's workspace is coming up.
 *
 * The container sleeps after five idle minutes, and the window is drawn before the page's own wake
 * has finished: a frame fetched in that first moment used to fall through to the approximation and
 * say the change could not be drawn, which is what the owner saw as "the preview is broken". This
 * is the honest answer instead — and it looks again by itself, so the change appears in the frame
 * without the owner reloading anything.
 */
function startingDocument(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
  <meta http-equiv="refresh" content="2">
  <style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f13;color:#d5dde5;font:15px/1.6 ui-sans-serif,system-ui,sans-serif}
  .n{max-width:44ch;padding:2rem;display:grid;gap:.6rem}
  b{font-weight:600;color:#fff} p{margin:0;color:#93a1ad;font-size:.9rem}
  .d{width:7px;height:7px;border-radius:50%;background:#7fb3d5;animation:p 1.2s ease-in-out infinite}
  @keyframes p{50%{opacity:.25}}
  </style></head><body><div class="n"><div class="d"></div><b>Your preview is starting.</b>
  <p>Your workspace is coming up. This page will show the change as soon as it is ready.</p>
  </div></body></html>`;
}

/**
 * The prepared revision's own document, re-served here.
 *
 * `null` means the workspace could not answer for this revision at all — and then the approximation
 * is what is left, labelled. A workspace that answers with a state (preparing, or failed) is passed
 * through as it answered: it says what is happening, and it is never the live page.
 */
async function fromRevision(input: {
  database: D1Database;
  site: { id: string };
  customerId: string;
  proposalId: string;
  identity: string;
  /** Already an encoded path: `/about%2Fteam` is one segment, `/about/team` is two. */
  route: string;
  query: string;
  origin: string;
  /** The digest of the content the document was rendered from, when the review holds content. */
  content: string | null;
  /** The exact stored review this document belongs to, carried on proxied asset URLs. */
  reviewId: string | null;
}): Promise<Response | null> {
  const agent = await readSiteAgent(input.database, input.site.id).catch(() => null);
  if (!agent) return null;
  /* `route` is an encoded path already, so it goes into this URL's path exactly as it stands.
     Parsing it as a decoded path first — or encoding it again — is what asks the runtime for a page
     the site does not serve. */
  const target = `${agent.baseUrl}/preview/${encodeURIComponent(input.identity)}${input.route}${input.query ? `?${input.query}` : ""}`;
  let answer: Response;
  try {
    answer = await fetch(target, {
      headers: { authorization: `Bearer ${agent.token}`, "user-agent": "WeAreHeadless/preview" },
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
  } catch (error) {
    console.error(`[preview] ${input.proposalId} could not reach the prepared revision`, error);
    return null;
  }
  if (!answer.ok) {
    /* 503 is the one answer that means "not yet" rather than "no": the container is asleep. Ask it
       to come up (the wake answers when it does, so this request is given two seconds and left to
       finish behind us) and show the starting document, which looks again in two. */
    if (answer.status === 503) {
      await fetch(`${agent.baseUrl}/wake`, {
        method: "POST",
        headers: { authorization: `Bearer ${agent.token}`, "user-agent": "WeAreHeadless/preview" },
        signal: AbortSignal.timeout(2_000),
      }).catch(() => undefined);
      return new Response(startingDocument(), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN", "x-preview-source": "starting" },
      });
    }
    return null;
  }

  const served = answer.headers.get("x-preview-revision") || input.identity;
  const state = answer.headers.get("x-preview-state") || "";
  const mount = answer.headers.get("x-preview-mount");
  const note = answer.headers.get("x-preview-note");
  let html = await answer.text();
  /* The document's own references name the workspace's preview prefix — the one URL that serves
     this revision. Pointed at this change's asset proxy, they reach the same revision through our
     own origin, without the workspace's own credential ever entering the browser. */
  if (mount) html = rewriteMounted(html, mount, assetPrefix(input.origin, input.customerId, input.proposalId), input.reviewId);

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-frame-options": "SAMEORIGIN",
      "x-preview-revision": served,
      "x-preview-source": state === "prepared" ? "revision" : "state",
      ...(input.content ? { "x-preview-content": input.content } : {}),
      ...(state ? { "x-preview-state": state } : {}),
      ...(note ? { "x-preview-note": note.slice(0, 300) } : {}),
    },
  });
}

/**
 * Restore the content the stored review for this change was frozen with, and return its digest.
 *
 * A preview read never builds content and never reads the live site/CMS: the durable review record
 * was frozen when the change was recorded, and this only pushes those exact stored bytes back to
 * the workspace when it does not already hold that digest. No stored review for this proposal and
 * identity means `null` (the frame falls back to what it does with no content), never a capture.
 *
 * Silent on every failure — this must never replace the frame with an error page.
 */
async function ensureContentForDraw(
  database: D1Database,
  site: SiteRow,
  revision: PreviewRevision,
  review: SiteReview | null,
): Promise<string | null> {
  if (revision.state !== "prepared") return null;
  if (!review) return null;
  if ((review.source?.identity ?? null) !== revision.identity) return null;
  try {
    const restored = await restoreReviewContent(database, site, review);
    return restored?.digest ?? null;
  } catch (error) {
    console.error(`[preview] ${site.id} could not restore revision ${revision.identity}'s content before drawing it`, error);
    return null;
  }
}

/**
 * One query value exactly as it was sent, without being decoded.
 *
 * `URLSearchParams` decodes `%2F` to `/`, which turns the one segment a route has into two before
 * anyone has read it: `/about%2Fteam` becomes `/about/team` and the runtime is asked for a page the
 * site does not serve. The frame's `path` is an encoded path (see lib/preview-route.ts), so it is
 * read off the raw query string here and handed on as encoded text.
 */
function rawQueryValue(search: string, name: string): string | null {
  for (const pair of search.replace(/^\?/, "").split("&")) {
    const at = pair.indexOf("=");
    if ((at < 0 ? pair : pair.slice(0, at)) === name) return at < 0 ? "" : pair.slice(at + 1);
  }
  return null;
}

export async function GET(request: Request, { params }: { params: Promise<{ customerId: string; proposalId: string }> }) {
  const { customerId, proposalId } = await params;
  const requestUrl = new URL(request.url);
  const askedReviewId = requestUrl.searchParams.get("r")?.trim() || null;
  /* No session: a sandboxed frame sends no cookies. The URL's signature is what says this change
     (and this exact stored review, when named) may be drawn — see lib/preview-frame-token.ts. A
     token minted for one review cannot fetch another. */
  if (!(await frameAllowed(customerId, proposalId, requestUrl.searchParams.get("k"), askedReviewId))) {
    return new Response("Not found", { status: 404 });
  }

  const database = await db();
  let change = await readChange(database, proposalId);
  if (!change || change.customerId !== customerId) return new Response("There is no sketch for this change", { status: 404 });
  /* The change names its own site. A customer can have several, so "the customer's site" is not
     the site this change was made on; drawing the newest one would put another site's review in
     this frame. A change whose site is not this customer's is not drawable here at all. */
  const site = await readSiteById(database, change.siteId);
  if (!site || site.customer_id !== customerId) return new Response("Not found", { status: 404 });
  const showable = change.kind === "pending" ? change.status === "pending" : change.status === "proposed";
  if (!showable) return new Response("There is no sketch for this change", { status: 404 });

  /* A request naming a review loads that exact row and verifies customer, site, change/proposal
     and source identity before anything is fetched. Superseded is rejected outright with 409;
     wrong/missing ids are 404 — no workspace or live read happens for either. */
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
    if (storedReview.status === "superseded") {
      return new Response(replacedDocument(), {
        status: 409,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
      });
    }
    change = (await readChange(database, proposalId, storedReview)) ?? change;
  }

  if (change.previewProblem) {
    return new Response(failedDocument(change.previewProblem), {
      status: 409,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
    });
  }
  if (!change.preview && !change.revision) {
    return new Response("There is no sketch for this change", { status: 404 });
  }

  /* The route the window is showing, as encoded text: the query value carries an encoded path, so
     `%2F` is one segment's slash and survives into the runtime's URL, and `/about/team` stays the
     two segments it is. See lib/preview-route.ts for the form and why it is canonical. */
  const { route, query } = splitRoute(rawQueryValue(requestUrl.search, "path"));

  if (change.revision?.identity) {
    /* The content first, in the one branch every draw of this review goes through (the live-site
       lane below never asks the workspace for anything). A change with no revision identity has no
       content to freeze and is never asked about. */
    /* `c` is the digest the dashboard's own page baked into this URL — a cache key, so a
       content-only change is a new document to the browser. It arrives from the browser, which is
       why it is only ever a syntax check here and never authority: a value that is not 64 lowercase
       hex was not written by the page, and is named once and otherwise ignored. A well-formed
       value that differs from what the workspace reports for this revision is stale; it may not
       cause a write, a rewrite or a recapture, and it may not change what is served. What this
       frame draws is the review the workspace holds, and only the workspace's own answer — no
       review to draw — is what freezes one. */
    const suppliedDigest = requestUrl.searchParams.get("c");
    if (suppliedDigest !== null && !/^[0-9a-f]{64}$/.test(suppliedDigest)) {
      console.warn(`[preview] ${proposalId} was drawn with a digest that is not a digest; ignoring it`);
    }
    const content = await ensureContentForDraw(database, site, change.revision, storedReview);
    const served = await fromRevision({
      database,
      site,
      customerId,
      proposalId,
      identity: change.revision.identity,
      route,
      query,
      origin: requestUrl.origin,
      content,
      reviewId: storedReview?.id ?? null,
    });
    if (served) return served;
  }

  if (!change.preview) {
    return new Response(undrawable(change.title), {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
    });
  }
  try {
    const live = await fetch(new URL(route, site.url), {
      headers: { "user-agent": "WeAreHeadless/preview" },
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!live.ok) return new Response("The site could not be reached", { status: 502 });
    const patched = patchPage(
      await live.text(),
      change.preview,
      site.url,
      assetPrefix(requestUrl.origin, customerId, proposalId),
      storedReview?.id ?? null,
    );
    /* Not one substitution landed and there is no CSS to draw: serving the untouched page under a
       "Preview" flag is the exact thing the owner reported ("I still see the live site"). Say it
       cannot be drawn instead. A look change is drawn by its CSS, so it passes here. */
    if (!drawable(change.preview, patched.applied)) {
      return new Response(undrawable(change.title), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
      });
    }
    /* Drawn, and said to be an approximation: the live page with the change's own words and rules
       applied, not a build. Nothing here is verified and nothing may offer it for release. */
    return new Response(withNote(patched.html, APPROXIMATION_LABEL), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-frame-options": "SAMEORIGIN",
        "x-preview-source": "approximation",
        "x-preview-verified": "false",
        "x-preview-publish-ready": "false",
      },
    });
  } catch {
    return new Response("The site could not be reached", { status: 502 });
  }
}

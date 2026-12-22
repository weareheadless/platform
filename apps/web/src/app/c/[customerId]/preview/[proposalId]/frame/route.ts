import { readChange, type ShownChange } from "@/lib/change-view";
import { drawable, patchPage } from "@/lib/code-preview";
import type { D1Database } from "@/lib/d1";
import { assetPrefix } from "@/lib/preview-assets";
import { db } from "@/lib/db";
import { frameAllowed } from "@/lib/preview-frame-token";
import { prepareReviewHost } from "@/lib/review-host";
import { readReviewContent, readSiteAgent, workspaceCall } from "@/lib/site-agent-api";
import { linkedReview, reviewContent, reviewRefForChange, type SiteReview } from "@/lib/site-reviews";
import { encodeRoute, splitRoute } from "@/lib/preview-route";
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

/** What the frame shows when the URL names a content digest that is not this review's frozen one. */
function staleDocument(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f13;color:#d5dde5;font:15px/1.6 ui-sans-serif,system-ui,sans-serif}
  .n{max-width:46ch;padding:2rem;display:grid;gap:.6rem}
  b{font-weight:600;color:#fff} p{margin:0;color:#93a1ad;font-size:.9rem}
  </style></head><body><div class="n"><b>This preview is out of date.</b>
  <p>Reload the workspace to see the review as it stands now.</p>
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

/** A review's source identity: 12 hex for a staged commit, 16 hex for a working-copy snapshot. */
const REVIEW_IDENTITY = /^rev-(?:[0-9a-f]{12}|[0-9a-f]{16})$/;
const HELD_CODE_IDENTITY = /^rev-[0-9a-f]{12}$/;
const COMMIT_OR_TREE = /^[0-9a-f]{40}$/i;

/** What a held review's frame shows when it has no staged tree or cannot be shown yet. */
function heldReviewDocument(message: string): string {
  const safe = message.replace(/[<>&]/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[char] ?? char).slice(0, 300);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f13;color:#d5dde5;font:15px/1.6 ui-sans-serif,system-ui,sans-serif}
  .n{max-width:46ch;padding:2rem;display:grid;gap:.6rem}
  b{font-weight:600;color:#fff} p{margin:0;color:#93a1ad;font-size:.9rem}
  </style></head><body><div class="n"><b>This held review cannot be shown here.</b>
  <p>${safe}</p>
  <p>This preview only shows the review's own build; the live site is never drawn in its place.</p>
  </div></body></html>`;
}

function heldHeaders(identity: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-frame-options": "SAMEORIGIN",
    "x-robots-tag": "noindex",
    "referrer-policy": "no-referrer",
    "x-preview-source": "review-host",
    "x-preview-state": "unavailable",
    "x-preview-revision": identity,
    ...extra,
  };
}

function heldUnavailable(message: string, status: number, identity: string): Response {
  return new Response(heldReviewDocument(message), { status, headers: heldHeaders(identity) });
}

/**
 * One held review, served from its own origin.
 *
 * The review host draws two inputs through this one path: a front build and a content source.
 * A staged code review's front is the production build of its commit's tree; a content-only
 * review's front is the site's current live front artifact, already stored (no rebuild). The
 * content source is the review's frozen bytes selected by review id. A review that has both uses
 * the staged build with its held content.
 *
 * The frame first makes the workspace ready for this source (staging the commit and tree when
 * one is named, or preparing the working copy), restores the review's frozen content by review
 * id, mints or refreshes the label in the dispatch host map, and redirects the iframe to the
 * review host. No development server, no live-page fallback, and no rewrite of the document:
 * root-relative references resolve on the host that served it.
 */
async function fromHeldReview(input: {
  database: D1Database;
  site: SiteRow;
  change: ShownChange;
  storedReview: SiteReview | null;
  identity: string;
  route: string;
  query: string;
}): Promise<Response> {
  const { change, storedReview, identity, site, database } = input;
  const revision = change.revision;
  if (!revision || revision.identity !== identity) {
    return heldUnavailable("This review's source revision could not be read, so its build cannot be shown.", 409, identity);
  }
  const stagedCandidate =
    Boolean(change.stagedRevision) && change.stagedRevision === identity && Boolean(change.stagedSha) && Boolean(change.stagedTree);
  /* A code review is always staged from a commit. A content review uses the site's current live
     stored front unless its own review also names a staged commit and tree. */
  const liveFront = change.kind === "pending" && !stagedCandidate;
  if (!liveFront && !stagedCandidate) {
    return heldUnavailable(
      "This held review has no staged commit and tree yet, so there is no build of it to show. Stage the review and look again.",
      200,
      identity,
    );
  }
  const sha = (change.stagedSha ?? "").trim().toLowerCase();
  const tree = (change.stagedTree ?? "").trim().toLowerCase();
  if (
    !liveFront &&
    (!COMMIT_OR_TREE.test(sha) ||
      !COMMIT_OR_TREE.test(tree) ||
      identity !== `rev-${sha.slice(0, 12)}` ||
      (revision.tree && revision.tree.toLowerCase() !== tree))
  ) {
    return heldUnavailable(
      "This held review's staged commit and tree do not match the revision it names, so nothing is shown.",
      409,
      identity,
    );
  }
  if (!storedReview) {
    return heldUnavailable("This held review has no frozen review to show.", 409, identity);
  }
  const reviewIdentity = storedReview.source?.identity ?? null;
  const reviewTree = storedReview.source?.tree ?? null;
  if (reviewIdentity !== identity || (!liveFront && (!reviewTree || reviewTree.toLowerCase() !== tree))) {
    return heldUnavailable(
      liveFront
        ? "The review's recorded source does not match the revision it names, so nothing is shown."
        : "The review's recorded source does not match the staged commit and tree, so nothing is shown.",
      409,
      identity,
    );
  }
  if (storedReview.status !== "ready") {
    return heldUnavailable("This held review is not ready to show.", storedReview.status === "superseded" ? 409 : 200, identity);
  }
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) {
    return heldUnavailable("The site's workspace is not configured, so this held review cannot be prepared.", 409, identity);
  }

  let prepared: Response;
  try {
    prepared = await workspaceCall(`${agent.baseUrl}/prepare`, agent.token, {
      method: "POST",
      body: liveFront ? { serve: false } : { commit: sha, tree, serve: false },
      timeout: 300_000,
    });
  } catch (error) {
    console.error(`[preview] ${site.id} could not reach its workspace to prepare ${identity}`, error);
    return heldUnavailable(
      liveFront
        ? "The workspace could not be reached to prepare this review."
        : "The workspace could not be reached to prepare the staged commit for this review.",
      503,
      identity,
    );
  }
  if (!prepared.ok) {
    const raw = await prepared.text().catch(() => "");
    let parsed: { error?: unknown } | null = null;
    try {
      parsed = JSON.parse(raw) as { error?: unknown } | null;
    } catch {
      // A non-JSON refusal is still a refusal; its status is what classifies it.
    }
    const detail = typeof parsed?.error === "string" ? parsed.error.trim() : "";
    /* The tenant container sleeps after five idle minutes. Between the wake and the site role
       listening on its port the Worker answers 503 (not running yet) or 500 ("the container is not
       listening"): both are the workspace coming up, not a refused review. Wake it behind this
       answer and let the frame look again by itself, as the working-copy lane does. */
    const comingUp =
      prepared.status === 503 ||
      (prepared.status === 500 && /container is not listening|sandbox is not running/i.test(detail));
    if (comingUp) {
      await fetch(`${agent.baseUrl}/wake`, {
        method: "POST",
        headers: { authorization: `Bearer ${agent.token}`, "user-agent": "WeAreHeadless/preview" },
        signal: AbortSignal.timeout(2_000),
      }).catch(() => undefined);
      return new Response(startingDocument(), {
        status: 200,
        headers: heldHeaders(identity, { "x-preview-state": "starting" }),
      });
    }
    const message = detail
      ? detail.slice(0, 300)
      : `The workspace refused to prepare ${liveFront ? "this review" : "the staged commit for this review"} (${prepared.status}).`;
    return heldUnavailable(message, 409, identity);
  }
  const preparedBody = (await prepared.json().catch(() => null)) as { identity?: unknown; tree?: unknown } | null;
  if (!liveFront) {
    if (!preparedBody || preparedBody.identity !== identity) {
      return heldUnavailable("The workspace prepared a different revision than this held review names.", 409, identity);
    }
    if (typeof preparedBody.tree === "string" && preparedBody.tree && preparedBody.tree.toLowerCase() !== tree) {
      return heldUnavailable("The workspace's prepared tree does not match the staged tree for this review.", 409, identity);
    }
  }

  const restoration = await ensureContentForDraw(database, site, { ...revision, state: "prepared" }, storedReview);
  if (!restoration.ok) {
    return heldUnavailable(restoration.message, 409, identity);
  }

  let host: string;
  try {
    host = await prepareReviewHost(storedReview.id, agent.workspaceId ?? site.id, identity);
  } catch (error) {
    console.error(`[preview] ${site.id} could not mint the review host for ${storedReview.id}`, error);
    return heldUnavailable("The review's own host could not be created, so its build cannot be shown yet.", 503, identity);
  }
  const location = `https://${host}${input.route}${input.query ? `?${input.query}` : ""}`;
  return new Response(null, {
    status: 307,
    headers: {
      location,
      "cache-control": "no-store",
      "x-frame-options": "SAMEORIGIN",
      "x-robots-tag": "noindex",
      "referrer-policy": "no-referrer",
      "x-preview-source": "review-host",
      "x-preview-state": "review",
      "x-preview-revision": identity,
      ...(restoration.digest ? { "x-preview-content": restoration.digest } : {}),
    },
  });
}

/**
 * Restore the content the stored review for this change was frozen with, verify the workspace
 * actually holds that exact digest, and return it.
 *
 * A preview read never builds content and never reads the live site/CMS: the durable review record
 * was frozen when the change was recorded, and this only pushes those exact stored bytes back to
 * the workspace when it does not already hold that digest, then reads the workspace's own digest
 * back so the response's content identity is confirmed upstream rather than synthesized here.
 *
 * A legacy change with no stored review returns `digest: null` and keeps the old path. A reviewed
 * revision whose content cannot be restored fails closed; the frame never falls through to the
 * sketch lane on that failure.
 */
async function ensureContentForDraw(
  database: D1Database,
  site: SiteRow,
  revision: PreviewRevision,
  review: SiteReview | null,
): Promise<{ ok: true; digest: string | null } | { ok: false; message: string }> {
  if (revision.state !== "prepared") return { ok: true, digest: null };
  if (!review) return { ok: true, digest: null };
  if ((review.source?.identity ?? null) !== revision.identity) {
    return { ok: false, message: "This review does not belong to this revision." };
  }
  const digest = review.content_digest;
  if (!digest || review.content_text === null) {
    return { ok: false, message: "This review has no frozen content to draw." };
  }
  const failed = (error: unknown): { ok: false; message: string } => {
    console.error(`[preview] ${site.id} could not restore revision ${revision.identity}'s content before drawing it`, error);
    return {
      ok: false,
      message: error instanceof Error && error.message.trim() ? error.message.slice(0, 200) : "The review's content could not be restored.",
    };
  };
  /* Connected sites have no workspace content freeze for now; their stored bytes still verify
     against their own digest before the digest is reported, and there is no upstream workspace.
     Platform and worker sites both have a workspace and restore their frozen content there. */
  if (site.provider === "wix") {
    try {
      const verified = await reviewContent(review);
      if (verified.digest !== digest) throw new Error("The stored review content does not match its digest.");
      return { ok: true, digest };
    } catch (error) {
      return failed(error);
    }
  }
  try {
    const agent = await readSiteAgent(database, site.id);
    if (!agent) return { ok: false, message: "The workspace for this review is not configured." };
    const held = await readReviewContent(agent, revision.identity, review.id);
    if (held?.digest === digest) return { ok: true, digest };
    /* Verify the stored bytes against their digest, then send those exact bytes — never a re-parsed
       and re-encoded object — so what the workspace receives is byte for byte what was frozen. */
    const verified = await reviewContent(review);
    if (verified.digest !== digest) throw new Error("The stored review content does not match its digest.");
    const answered = await workspaceCall(
      `${agent.baseUrl}/revision/${encodeURIComponent(revision.identity)}/review-content?review=${encodeURIComponent(review.id)}`,
      agent.token,
      {
        method: "POST",
        body: { digest: verified.digest, content_text: verified.text },
        timeout: 20_000,
      },
    );
    if (!answered.ok) {
      const said = await answered.text().catch(() => "");
      throw new Error(
        `The workspace would not take this review's content (${answered.status})${said ? `: ${said.slice(0, 200)}` : ""}`,
      );
    }
    const confirmed = await readReviewContent(agent, revision.identity, review.id);
    if (confirmed?.digest !== digest) {
      throw new Error("The workspace did not confirm this review's content digest after restoring it.");
    }
    return { ok: true, digest };
  } catch (error) {
    return failed(error);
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
    if ((at < 0 ? pair : pair.slice(0, at)) === name) {
      const raw = at < 0 ? "" : pair.slice(at + 1);
      /* Callers put the canonical encoded path through encodeRouteQuery, so the outer query layer
         is percent-encoded once. Next normalizes request URLs by re-encoding the query, so the
         value is read back off the raw query string and decoded exactly once. A value starting
         with a literal `/` (a direct request or an older URL) is already the canonical path. */
      if (raw.startsWith("/")) return raw;
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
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
     wrong/missing ids are 404 — no workspace or live read happens for either. A reviewed revision
     is immutable, so a request with no review id cannot silently choose the newest row or fall
     back to the sketch lane; legacy changes with no stored review keep their old route. */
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
  } else {
    const existing = await reviewRefForChange(database, site.id, {
      ...(change.kind === "code"
        ? { proposalId: change.id, identity: change.revision?.identity ?? null }
        : { changeId: change.id }),
    });
    if (existing) {
      return new Response(failedDocument("This review must be named exactly to draw it. Reload the workspace."), {
        status: 409,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
      });
    }
  }

  /* `c` is the content digest the dashboard's own page baked into this URL. It arrives from the
     browser, so it is never authority: a digest that does not match the exact stored review's
     frozen digest is stale and is rejected before any workspace or live read. */
  const suppliedDigest = requestUrl.searchParams.get("c");
  if (suppliedDigest !== null) {
    const expectedDigest = storedReview?.content_digest ?? null;
    if (!/^[0-9a-f]{64}$/.test(suppliedDigest)) {
      console.warn(`[preview] ${proposalId} was drawn with a digest that is not a digest; rejecting it`);
    } else if (suppliedDigest !== expectedDigest) {
      console.warn(`[preview] ${proposalId} was drawn with a stale digest; rejecting it`);
    }
    if (suppliedDigest !== expectedDigest) {
      return new Response(staleDocument(), {
        status: 409,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
      });
    }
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

  const heldIdentity = storedReview?.source?.identity ?? change.revision?.identity ?? null;
  const heldLane =
    change.kind === "code"
      ? Boolean(change.revision?.identity && HELD_CODE_IDENTITY.test(change.revision.identity))
      : Boolean(storedReview && heldIdentity && REVIEW_IDENTITY.test(heldIdentity));
  if (heldLane && heldIdentity) {
    return fromHeldReview({
      database,
      site,
      change,
      storedReview,
      identity: heldIdentity,
      route,
      query,
    });
  }

  /* A review is served only by its own host. The prepared-revision lane that fetched the
     workspace's dev server is retired: a revision with no staged commit has no native build to
     show, and a frozen review never falls through to the live sketch or live page. */
  if (storedReview) {
    return new Response(failedDocument("This review has no staged build that can be drawn here."), {
      status: 409,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
    });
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
      null,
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

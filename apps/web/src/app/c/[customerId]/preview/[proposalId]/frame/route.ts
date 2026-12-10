import { readChange } from "@/lib/change-view";
import { drawable, patchPage } from "@/lib/code-preview";
import { assetPrefix } from "@/lib/preview-assets";
import { db } from "@/lib/db";
import { frameAllowed } from "@/lib/preview-frame-token";
import { readSite } from "@/lib/sites";

/**
 * The sketch, on its own, for the frame in the editor.
 *
 * The document has to be the site's own page with the change applied — not our page around it —
 * so it can sit inside the same frame the live site uses. Same rules as the proposal page: the
 * live page is fetched, scripts are stripped from it and from the replacement, and nothing here
 * can write.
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

export async function GET(request: Request, { params }: { params: Promise<{ customerId: string; proposalId: string }> }) {
  const { customerId, proposalId } = await params;
  /* No session: a sandboxed frame sends no cookies. The URL's signature is what says this change
     may be drawn — see lib/preview-frame-token.ts. Nothing else is readable with it. */
  if (!(await frameAllowed(customerId, proposalId, new URL(request.url).searchParams.get("k")))) {
    return new Response("Not found", { status: 404 });
  }

  const database = await db();
  const change = await readChange(database, proposalId);
  const showable = change ? (change.kind === "pending" ? change.status === "pending" : change.status === "proposed") : false;
  if (!change || change.customerId !== customerId || !change.preview || !showable) {
    return new Response("There is no sketch for this change", { status: 404 });
  }
  const site = await readSite(database, customerId);
  if (!site) return new Response("Not found", { status: 404 });

  const asked = new URL(request.url).searchParams.get("path") ?? "/";
  const path = asked.startsWith("/") && !asked.startsWith("//") ? asked : "/";
  try {
    const live = await fetch(new URL(path, site.url), {
      headers: { "user-agent": "WeAreHeadless/preview" },
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!live.ok) return new Response("The site could not be reached", { status: 502 });
    const patched = patchPage(await live.text(), change.preview, site.url, assetPrefix(new URL(request.url).origin, customerId, proposalId));
    /* Not one substitution landed and there is no CSS to draw: serving the untouched page under a
       "Preview" flag is the exact thing the owner reported ("I still see the live site"). Say it
       cannot be drawn instead. A look change is drawn by its CSS, so it passes here. */
    if (!drawable(change.preview, patched.applied)) {
      return new Response(undrawable(change.title), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
      });
    }
    return new Response(patched.html, {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
    });
  } catch {
    return new Response("The site could not be reached", { status: 502 });
  }
}

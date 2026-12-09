import { readViewer } from "@/lib/auth";
import { readChange } from "@/lib/change-view";
import { patchPage } from "@/lib/code-preview";
import { db } from "@/lib/db";
import { canSee } from "@/lib/session";
import { readSite } from "@/lib/sites";

/**
 * The sketch, on its own, for the frame in the editor.
 *
 * The document has to be the site's own page with the change applied — not our page around it —
 * so it can sit inside the same frame the live site uses. Same rules as the proposal page: the
 * live page is fetched, scripts are stripped from it and from the replacement, and nothing here
 * can write.
 */
export async function GET(request: Request, { params }: { params: Promise<{ customerId: string; proposalId: string }> }) {
  const { customerId, proposalId } = await params;
  const viewer = await readViewer();
  if (!viewer.session || !canSee(viewer.session, customerId)) return new Response("Not found", { status: 404 });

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
    const { html } = patchPage(await live.text(), change.preview, site.url);
    return new Response(html, {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "SAMEORIGIN" },
    });
  } catch {
    return new Response("The site could not be reached", { status: 502 });
  }
}

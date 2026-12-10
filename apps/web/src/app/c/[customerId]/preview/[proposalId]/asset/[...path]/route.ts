import { readChange } from "@/lib/change-view";
import { db } from "@/lib/db";
import { assetPrefix, assetType, proxied, rewriteStylesheet } from "@/lib/preview-assets";
import { readSite } from "@/lib/sites";

/**
 * The site's own files, through our origin, so the preview is the site and not a facsimile.
 *
 * The sketch is framed with `sandbox="allow-scripts"`, which gives it an opaque origin: scripts run
 * (her hero is a custom element with a shadow root), and the document cannot touch the app. An
 * opaque origin is cross-origin to everything, so her self-hosted faces were refused and the header
 * fell back to another family — the owner read that as "she changed the font". This route answers
 * with `Access-Control-Allow-Origin: *` and keeps the site's directory structure, so both the
 * page's references and a stylesheet's relative `url()`s land here.
 *
 * It carries no session: a sandboxed document makes its subresource requests without cookies, so a
 * session check would 404 every asset. What is served is bounded instead — one site, one of the
 * mapped customer's changes, page assets only by extension, no `..`, no absolute URL, and a size
 * cap. These are the site's public files; the change id only says which site.
 */
const CAP = 8 * 1024 * 1024;

export async function GET(request: Request, { params }: { params: Promise<{ customerId: string; proposalId: string; path: string[] }> }) {
  const { customerId, proposalId, path } = await params;
  const rest = (path ?? []).join("/");
  if (!rest || !proxied(rest)) return new Response("Not found", { status: 404 });

  const database = await db();
  const change = await readChange(database, proposalId);
  if (!change || change.customerId !== customerId) return new Response("Not found", { status: 404 });
  const site = await readSite(database, customerId);
  if (!site) return new Response("Not found", { status: 404 });

  const asked = new URL(request.url).search;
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

  const length = Number(upstream.headers.get("content-length") ?? "0");
  if (length > CAP) return new Response("That file is too large to preview", { status: 413 });

  const type = assetType(rest) ?? upstream.headers.get("content-type") ?? "application/octet-stream";
  const prefix = assetPrefix(new URL(request.url).origin, customerId, proposalId);
  const body = type.startsWith("text/css") ? rewriteStylesheet(await upstream.text(), prefix) : await upstream.arrayBuffer();
  if (body instanceof ArrayBuffer && body.byteLength > CAP) return new Response("That file is too large to preview", { status: 413 });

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

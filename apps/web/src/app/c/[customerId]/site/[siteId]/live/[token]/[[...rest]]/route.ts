import { readSiteAgent, type SiteAgent } from "@/lib/site-agent-api";
import { db } from "@/lib/db";
import { bounded } from "@/lib/preview-assets";
import { liveAllowed } from "@/lib/preview-frame-token";
import {
  rewriteLiveHtml,
  rewriteLiveModule,
  rewriteLiveStylesheet,
} from "@/lib/live-preview";
import { splitRoute } from "@/lib/preview-route";
import { readSiteById } from "@/lib/sites";

/**
 * The workspace's live working-copy preview, served through one short-lived capability.
 *
 * Rule 7's preview is the tenant's own dev server on its checkout (`/live`), not a review build:
 * an edit is the next reload. The iframe is sandboxed and sends no cookies, so the signed token
 * in the path authorises this site's working copy and nothing else, and all of the page's
 * assets stay under the same prefix so their relative URLs and CORS-open fonts keep working.
 * A review is never served here; its own staged build lives on its own host.
 */

const DOC_TIMEOUT_MS = 60_000;
const POLL_TIMEOUT_MS = 15_000;
const ASSET_TIMEOUT_MS = 20_000;
const CAP = 16 * 1024 * 1024;

export const dynamic = "force-dynamic";

function rawQueryValue(search: string, name: string): string | null {
  for (const pair of search.replace(/^\?/, "").split("&")) {
    const at = pair.indexOf("=");
    if ((at < 0 ? pair : pair.slice(0, at)) === name) {
      const raw = at < 0 ? "" : pair.slice(at + 1);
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

function escapeHtml(value: string): string {
  return value.replace(
    /[<>&"]/g,
    (char) =>
      ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[char] ?? char,
  );
}

function stateDocument(
  title: string,
  detail: string,
  refresh: boolean,
): string {
  const script = refresh
    ? `<script>(function(){var t=document.getElementById('w-title'),d=document.getElementById('w-detail');
      function look(){fetch(location.href,{headers:{accept:'application/json'},cache:'no-store'})
        .then(function(r){return r.json();}).then(function(s){
          if(!s){setTimeout(look,2000);return;}
          if(s.ready){location.reload();return;}
          if(typeof s.title==='string'&&t){t.textContent=s.title;}
          if(typeof s.message==='string'&&d){d.textContent=s.message;}
          if(s.refresh===false)return;setTimeout(look,2000);
        }).catch(function(){setTimeout(look,2500);});}
      setTimeout(look,1500);})();</script>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f13;color:#d5dde5;font:15px/1.6 ui-sans-serif,system-ui,sans-serif}
    .n{max-width:48ch;padding:2rem;display:grid;gap:.6rem}
    b{font-weight:600;color:#fff}p{margin:0;color:#93a1ad;font-size:.9rem}
    @keyframes p{50%{opacity:.25}}
    .d{width:7px;height:7px;border-radius:50%;background:#7fb3d5;animation:p 1.2s ease-in-out infinite}
    </style></head><body><div class="n"><div class="d" aria-hidden="true"></div><b id="w-title">${escapeHtml(title)}</b><p id="w-detail">${escapeHtml(detail)}</p></div>${script}</body></html>`;
}

function htmlHeaders(
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-frame-options": "SAMEORIGIN",
    "x-robots-tag": "noindex",
    "referrer-policy": "no-referrer",
    ...extra,
  };
}

function assetHeaders(
  type: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    "content-type": type,
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
    ...extra,
  };
}

function jsonAnswer(value: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
    },
  });
}

function cleanMount(value: string | null): string {
  const mount = (value ?? "").trim().replace(/\/+$/, "");
  if (!mount) return "";
  return mount.startsWith("/") ? mount : `/${mount}`;
}

function rewriteLocation(
  location: string,
  prefix: string,
  mount: string,
): string {
  if (!location.startsWith("/") || location.startsWith("//")) return location;
  let path = location;
  if (mount) {
    if (path === mount) path = "/";
    else if (path.startsWith(`${mount}/`)) path = path.slice(mount.length);
  }
  return `${prefix}${path}`;
}

function upstreamAuth(
  agent: SiteAgent,
  accept?: string | null,
  range?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${agent.token}`,
    "user-agent": "WeAreHeadless/preview",
  };
  if (accept) headers.accept = accept;
  if (range) headers.range = range;
  return headers;
}

async function wakeWorkspace(agent: SiteAgent): Promise<void> {
  await fetch(`${agent.baseUrl}/wake`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${agent.token}`,
      "user-agent": "WeAreHeadless/preview",
    },
    signal: AbortSignal.timeout(2_000),
  }).catch(() => undefined);
}

function sleeping(status: number, body: string): boolean {
  return (
    status === 503 ||
    (status === 500 &&
      /container is not listening|sandbox is not running|not running; call ensure/i.test(
        body,
      ))
  );
}

function snapshotMissing(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { code?: unknown; error?: unknown };
    if (parsed.code !== "snapshot_missing") return null;
    return typeof parsed.error === "string" && parsed.error.trim()
      ? parsed.error.trim()
      : "The preview's D1 snapshot has not been refreshed yet.";
  } catch {
    return null;
  }
}

function siteRoute(rest: string[] | undefined): string {
  const parts = (rest ?? []).filter((part) => typeof part === "string");
  return parts.length ? `/${parts.join("/")}` : "/";
}

async function pollDocument(
  agent: SiteAgent,
  target: string,
  route: string,
): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      headers: upstreamAuth(agent, "text/html"),
      signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
      cache: "no-store",
      redirect: "manual",
    });
  } catch {
    return jsonAnswer({
      ready: false,
      state: "starting",
      title: "Your preview is starting",
      message:
        "Your workspace is coming up. This page will show the site as soon as it is ready.",
      refresh: true,
    });
  }
  if (upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined);
    return jsonAnswer({ ready: true, state: "ready", route });
  }
  const raw = await upstream.text().catch(() => "");
  if (sleeping(upstream.status, raw)) {
    await wakeWorkspace(agent);
    return jsonAnswer({
      ready: false,
      state: "starting",
      title: "Your preview is starting",
      message:
        "Your workspace is coming up. This page will show the site as soon as it is ready.",
      refresh: true,
    });
  }
  const missing = snapshotMissing(raw);
  if (missing) {
    return jsonAnswer({
      ready: false,
      state: "snapshot_missing",
      title: "Preview data needs a refresh",
      message: missing,
      refresh: false,
    });
  }
  return jsonAnswer({
    ready: false,
    state: "failed",
    title: "Your preview could not be loaded",
    message: `The workspace answered ${upstream.status}${raw.trim() ? `: ${raw.trim().slice(0, 200)}` : "."}`,
    refresh: false,
  });
}

async function serveAsset(
  request: Request,
  agent: SiteAgent,
  rest: string[],
  prefix: string,
): Promise<Response> {
  const direct = rest.join("/");
  if (!direct || direct.length > 400 || !bounded(direct)) {
    return new Response("Not found", {
      status: 404,
      headers: assetHeaders("text/plain; charset=utf-8"),
    });
  }
  const incoming = new URL(request.url);
  const target = `${agent.baseUrl}/live/${direct}${incoming.search}`;
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      headers: upstreamAuth(
        agent,
        request.headers.get("accept"),
        request.headers.get("range"),
      ),
      signal: AbortSignal.timeout(ASSET_TIMEOUT_MS),
      cache: "no-store",
      redirect: "manual",
    });
  } catch {
    return new Response("The workspace could not be reached", {
      status: 503,
      headers: assetHeaders("text/plain; charset=utf-8"),
    });
  }
  const mount = cleanMount(upstream.headers.get("x-preview-mount"));
  if (upstream.status >= 300 && upstream.status < 400) {
    const location = upstream.headers.get("location") ?? "";
    await upstream.body?.cancel().catch(() => undefined);
    return new Response(null, {
      status: upstream.status,
      headers: {
        location: rewriteLocation(location, prefix, mount),
        "cache-control": "no-store",
      },
    });
  }
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined);
    return new Response(
      upstream.status === 404
        ? "Not found"
        : "The preview file could not be loaded",
      {
        status: upstream.status,
        headers: assetHeaders("text/plain; charset=utf-8"),
      },
    );
  }
  const type =
    upstream.headers.get("content-type") ?? "application/octet-stream";
  const length = Number(upstream.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > CAP) {
    await upstream.body?.cancel().catch(() => undefined);
    return new Response("That file is too large to preview", {
      status: 413,
      headers: assetHeaders("text/plain; charset=utf-8"),
    });
  }
  const route = `/${direct}`;
  if (type.toLowerCase().startsWith("text/html")) {
    const html = rewriteLiveHtml(await upstream.text(), {
      prefix,
      mount,
      route,
    });
    return new Response(html, {
      status: upstream.status,
      headers: htmlHeaders({
        "x-preview-state": upstream.headers.get("x-preview-state") ?? "live",
        ...(upstream.headers.get("x-preview-revision")
          ? {
              "x-preview-revision": upstream.headers.get("x-preview-revision")!,
            }
          : {}),
      }),
    });
  }
  if (/text\/css/i.test(type)) {
    const css = rewriteLiveStylesheet(await upstream.text(), {
      prefix,
      mount,
      route,
    });
    return new Response(css, {
      status: upstream.status,
      headers: assetHeaders("text/css; charset=utf-8"),
    });
  }
  if (/(?:java|ecma)script|typescript/i.test(type)) {
    const code = rewriteLiveModule(await upstream.text(), { prefix, mount });
    return new Response(code, {
      status: upstream.status,
      headers: assetHeaders(type),
    });
  }
  const body = await upstream.arrayBuffer();
  if (body.byteLength > CAP) {
    return new Response("That file is too large to preview", {
      status: 413,
      headers: assetHeaders("text/plain; charset=utf-8"),
    });
  }
  const extra: Record<string, string> = {};
  for (const name of ["content-range", "accept-ranges"]) {
    const value = upstream.headers.get(name);
    if (value) extra[name] = value;
  }
  return new Response(body, {
    status: upstream.status,
    headers: assetHeaders(type, extra),
  });
}

async function GET(
  request: Request,
  {
    params,
  }: {
    params: Promise<{
      customerId: string;
      siteId: string;
      token: string;
      rest?: string[];
    }>;
  },
): Promise<Response> {
  const { customerId, siteId, token, rest } = await params;
  if (!(await liveAllowed(customerId, siteId, token)))
    return new Response("Not found", { status: 404 });

  const database = await db();
  const site = await readSiteById(database, siteId);
  if (!site || site.customer_id !== customerId)
    return new Response("Not found", { status: 404 });
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) {
    return new Response(
      stateDocument(
        "Your workspace is not configured",
        "This site has no workspace that can serve a live preview.",
        false,
      ),
      { status: 409, headers: htmlHeaders() },
    );
  }

  const prefix = `/c/${encodeURIComponent(customerId)}/site/${encodeURIComponent(siteId)}/live/${encodeURIComponent(token)}`;
  if (rest && rest.length > 0) return serveAsset(request, agent, rest, prefix);

  const incoming = new URL(request.url);
  const rawPath = rawQueryValue(incoming.search, "path");
  const { route, query } = splitRoute(rawPath ?? "/");
  const target = `${agent.baseUrl}/live${route}${query ? `?${query}` : ""}`;
  const wantsJson = (request.headers.get("accept") ?? "")
    .toLowerCase()
    .includes("application/json");
  if (wantsJson) return pollDocument(agent, target, route);

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      headers: upstreamAuth(agent, "text/html"),
      signal: AbortSignal.timeout(DOC_TIMEOUT_MS),
      cache: "no-store",
      redirect: "manual",
    });
  } catch {
    await wakeWorkspace(agent);
    return new Response(
      stateDocument(
        "Your preview is starting",
        "Your workspace is coming up. This page will show the site as soon as it is ready.",
        true,
      ),
      { status: 200, headers: htmlHeaders({ "x-preview-state": "starting" }) },
    );
  }
  const mount = cleanMount(upstream.headers.get("x-preview-mount"));
  if (upstream.status >= 300 && upstream.status < 400) {
    const location = upstream.headers.get("location") ?? "";
    await upstream.body?.cancel().catch(() => undefined);
    return new Response(null, {
      status: upstream.status,
      headers: {
        location: rewriteLocation(location, prefix, mount),
        "cache-control": "no-store",
      },
    });
  }
  if (!upstream.ok) {
    const raw = await upstream.text().catch(() => "");
    const missing = snapshotMissing(raw);
    if (missing) {
      return new Response(
        stateDocument("Preview data needs a refresh", missing, false),
        {
          status: 200,
          headers: htmlHeaders({ "x-preview-state": "snapshot-missing" }),
        },
      );
    }
    if (sleeping(upstream.status, raw)) {
      await wakeWorkspace(agent);
      return new Response(
        stateDocument(
          "Your preview is starting",
          "Your workspace is coming up. This page will show the site as soon as it is ready.",
          true,
        ),
        {
          status: 200,
          headers: htmlHeaders({ "x-preview-state": "starting" }),
        },
      );
    }
    return new Response(
      stateDocument(
        "Your preview could not be loaded",
        `The workspace answered ${upstream.status}${raw.trim() ? `: ${raw.trim().slice(0, 200)}` : "."}`,
        false,
      ),
      {
        status: upstream.status >= 500 ? 503 : upstream.status,
        headers: htmlHeaders({ "x-preview-state": "failed" }),
      },
    );
  }

  const type =
    upstream.headers.get("content-type") ?? "text/html; charset=utf-8";
  if (!type.toLowerCase().startsWith("text/html")) {
    const body = await upstream.arrayBuffer();
    return new Response(body, {
      status: upstream.status,
      headers: assetHeaders(type),
    });
  }
  const html = rewriteLiveHtml(await upstream.text(), { prefix, mount, route });
  const state = upstream.headers.get("x-preview-state") ?? "live";
  const revision = upstream.headers.get("x-preview-revision");
  return new Response(html, {
    status: upstream.status,
    headers: htmlHeaders({
      "x-preview-state": state,
      ...(revision ? { "x-preview-revision": revision } : {}),
      ...(upstream.headers.get("x-preview-note")
        ? {
            "x-preview-note": upstream.headers
              .get("x-preview-note")!
              .slice(0, 300),
          }
        : {}),
    }),
  });
}

export { GET };
export { GET as HEAD };

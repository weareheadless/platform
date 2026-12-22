import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  rewriteLiveHtml,
  rewriteLiveModule,
  rewriteLiveStylesheet,
} from "@/lib/live-preview";

/**
 * The workspace's live working-copy frame is the site's own dev server, under one short-lived
 * capability prefix. Its document writes root-relative references for its own origin, so every
 * HTML attribute, stylesheet URL and JavaScript module specifier is moved under that prefix;
 * external URLs and fragments stay exactly as the site wrote them.
 */

const PREFIX = "/c/tenant-a/site/site-a/live/token";
const MOUNT = "/v1/workspace/live";

describe("live working-copy rewrites", () => {
  it("moves root-relative document, media, stylesheet and inline script references under the prefix", () => {
    const html = rewriteLiveHtml(
      `<!doctype html><html><head>
<link rel="stylesheet" href="/src/styles.css">
<script type="module" src="/src/main.js"></script>
</head><body>
<a href="/about">About</a><a href="#contact">Contact</a><a href="https://example.com/x">External</a>
<form action="/contact"></form>
<img src="/images/a.jpg" srcset="/images/a.jpg 1x, /images/b.jpg 2x">
<div style="background:url('/images/bg.png')"></div>
<script>import x from "/src/x.js"; const u = new URL("/src/y.js", import.meta.url); const e = "https://example.com/e";</script>
<script>import y from "./relative.js";</script>
</body></html>`,
      { prefix: PREFIX, mount: MOUNT, route: "/" },
    );

    expect(html).toContain(`href="${PREFIX}/src/styles.css"`);
    expect(html).toContain(`src="${PREFIX}/src/main.js"`);
    expect(html).toContain(`<a href="${PREFIX}/about">About</a>`);
    expect(html).toContain('href="#contact"');
    expect(html).toContain('href="https://example.com/x"');
    expect(html).toContain(`<form action="${PREFIX}/contact">`);
    expect(html).toContain(`src="${PREFIX}/images/a.jpg"`);
    expect(html).toContain(`srcset="${PREFIX}/images/a.jpg 1x, ${PREFIX}/images/b.jpg 2x"`);
    expect(html).toContain(`url('${PREFIX}/images/bg.png')`);
    expect(html).toContain(`import x from "${PREFIX}/src/x.js"`);
    expect(html).toContain(`new URL("${PREFIX}/src/y.js"`);
    expect(html).toContain('const e = "https://example.com/e"');
    expect(html).toContain(`import y from "${PREFIX}/relative.js"`);
  });

  it("does not double-prefix a reference already under the workspace mount", () => {
    const html = rewriteLiveHtml(
      `<html><head><link rel="stylesheet" href="/v1/workspace/live/src/site.css"></head><body></body></html>`,
      { prefix: PREFIX, mount: MOUNT, route: "/" },
    );
    expect(html).toContain(`href="${PREFIX}/src/site.css"`);
    expect(html).not.toContain(`${PREFIX}${MOUNT}`);
  });

  it("rewrites stylesheet url() and @import references and leaves external or relative ones", () => {
    const css = rewriteLiveStylesheet(
      `@import "/src/base.css"; @font-face{src:url("/fonts/f.woff2")} .a{background:url(../images/a.png)} .b{background:url(https://cdn.example/b.png)}`,
      { prefix: PREFIX, mount: MOUNT, route: "/src/styles/main.css" },
    );
    expect(css).toContain(`@import "${PREFIX}/src/base.css"`);
    expect(css).toContain(`url("${PREFIX}/fonts/f.woff2")`);
    expect(css).toContain(`url(${PREFIX}/src/images/a.png)`);
    expect(css).toContain("url(https://cdn.example/b.png)");
  });

  it("rewrites module specifiers without touching package or external imports", () => {
    const js = rewriteLiveModule(
      `import a from "/src/a.js"; import b from "./b.js"; import c from "astro/runtime"; const u = new URL("/img/x.png", import.meta.url); const e = new URL("https://example.com/", import.meta.url);`,
      { prefix: PREFIX, mount: MOUNT },
    );
    expect(js).toContain(`from "${PREFIX}/src/a.js"`);
    expect(js).toContain('from "./b.js"');
    expect(js).toContain('from "astro/runtime"');
    expect(js).toContain(`new URL("${PREFIX}/img/x.png"`);
    expect(js).toContain('new URL("https://example.com/"');
  });
});

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  calls: [] as { method: string; url: string }[],
  mode: "ok" as "ok" | "sleeping" | "failed",
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

describe("the dashboard live route", () => {
  beforeEach(async () => {
    process.env.SESSION_SECRET = "test-secret";
    state.calls = [];
    state.mode = "ok";
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://a.example.com', 'ready', 'emdash', 'owner/site')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', NULL, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
      )
      .run();
    state.database = database;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      state.calls.push({ method, url: url.toString() });
      if (url.hostname !== "workspace.test") return new Response("unexpected", { status: 500 });
      if (url.pathname.endsWith("/wake") && method === "POST") {
        return new Response(JSON.stringify({ state: "starting" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (state.mode === "sleeping") {
        return new Response(JSON.stringify({ error: "the sandbox is not running; call ensure and bootstrap" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      if (state.mode === "failed") {
        return new Response(JSON.stringify({ error: "the site role failed" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      const path = url.pathname.replace(/^\/v1\/workspace\/live/, "") || "/";
      if (path === "/" || path === "/about") {
        return new Response(
          `<!doctype html><html><head><link rel="stylesheet" href="/src/site.css"><script type="module" src="/src/main.js"></script></head><body><a href="/about">About</a><h1>Home</h1></body></html>`,
          {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8", "x-preview-mount": "/v1/workspace/live" },
          },
        );
      }
      if (path.endsWith(".css")) {
        return new Response(`body{background:url("/images/bg.png")}`, {
          status: 200,
          headers: { "content-type": "text/css; charset=utf-8", "x-preview-mount": "/v1/workspace/live" },
        });
      }
      if (path.endsWith(".js")) {
        return new Response(`import x from "/src/x.js";`, {
          status: 200,
          headers: { "content-type": "text/javascript; charset=utf-8", "x-preview-mount": "/v1/workspace/live" },
        });
      }
      return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function ask(
    path: string,
    init: RequestInit = {},
    params: { token: string; siteId?: string; rest?: string[] },
  ) {
    const { GET } = await import("@/app/c/[customerId]/site/[siteId]/live/[token]/[[...rest]]/route");
    return GET(new Request(`https://app.test${path}`, init), {
      params: Promise.resolve({
        customerId: "tenant-a",
        siteId: params.siteId ?? "site-a",
        token: params.token,
        ...(params.rest ? { rest: params.rest } : {}),
      }),
    });
  }

  it("serves the working-copy document under the capability prefix with rewritten references", async () => {
    const { liveToken } = await import("@/lib/preview-frame-token");
    const token = await liveToken("tenant-a", "site-a");
    const answer = await ask(`/c/tenant-a/site/site-a/live/${token}?path=%2Fabout`, {}, { token });

    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.headers.get("x-robots-tag")).toBe("noindex");
    expect(answer.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    const html = await answer.text();
    expect(html).toContain("Home");
    expect(html).toContain(`href="/c/tenant-a/site/site-a/live/${token}/src/site.css"`);
    expect(html).toContain(`src="/c/tenant-a/site/site-a/live/${token}/src/main.js"`);
    expect(html).toContain(`href="/c/tenant-a/site/site-a/live/${token}/about"`);
    expect(state.calls.some((call) => call.url.endsWith("/v1/workspace/live/about"))).toBe(true);
  });

  it("proxies rewritten CSS and JavaScript assets with CORS and no-store", async () => {
    const { liveToken } = await import("@/lib/preview-frame-token");
    const token = await liveToken("tenant-a", "site-a");
    const css = await ask(`/c/tenant-a/site/site-a/live/${token}/src/site.css`, {}, { token, rest: ["src", "site.css"] });
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(css.headers.get("access-control-allow-origin")).toBe("*");
    expect(await css.text()).toBe(`body{background:url("/c/tenant-a/site/site-a/live/${token}/images/bg.png")}`);

    const js = await ask(`/c/tenant-a/site/site-a/live/${token}/src/main.js`, {}, { token, rest: ["src", "main.js"] });
    expect(await js.text()).toBe(`import x from "/c/tenant-a/site/site-a/live/${token}/src/x.js";`);
  });

  it("refuses a token for another site or an edited token before any workspace request", async () => {
    const { liveToken } = await import("@/lib/preview-frame-token");
    const token = await liveToken("tenant-a", "site-a");
    const wrong = await ask(`/c/tenant-a/site/site-a/live/${token}x`, {}, { token: `${token}x` });
    expect(wrong.status).toBe(404);
    const other = await ask(`/c/tenant-a/site/site-a/live/${token}`, {}, { siteId: "site-b", token });
    expect(other.status).toBe(404);
    expect(state.calls).toEqual([]);
  });

  it("shows one starting document that polls while the workspace sleeps, and wakes it", async () => {
    state.mode = "sleeping";
    const { liveToken } = await import("@/lib/preview-frame-token");
    const token = await liveToken("tenant-a", "site-a");
    const answer = await ask(`/c/tenant-a/site/site-a/live/${token}`, {}, { token });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-state")).toBe("starting");
    const html = await answer.text();
    expect(html).toContain("Your preview is starting");
    expect(html).toContain("setTimeout");
    expect(html).not.toContain("http-equiv=\"refresh\"");
    expect(state.calls.some((call) => call.method === "POST" && call.url.endsWith("/wake"))).toBe(true);

    const polled = await ask(
      `/c/tenant-a/site/site-a/live/${token}`,
      { headers: { accept: "application/json" } },
      { token },
    );
    expect(polled.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await polled.json()).toMatchObject({ ready: false, state: "starting", refresh: true });
  });

  it("reports a failed workspace once and stops polling", async () => {
    state.mode = "failed";
    const { liveToken } = await import("@/lib/preview-frame-token");
    const token = await liveToken("tenant-a", "site-a");
    const answer = await ask(`/c/tenant-a/site/site-a/live/${token}`, {}, { token });
    expect(answer.status).toBe(503);
    const html = await answer.text();
    expect(html).toContain("Your preview could not be loaded");
    expect(html).toContain("the site role failed");
    expect(html).not.toContain("setTimeout(look");
  });
});

/**
 * Rewrites for the workspace's live working-copy frame.
 *
 * Rule 7's preview is the tenant's own dev server on the checkout, reached through the dashboard
 * with a short-lived capability in the path. The dev server writes root-relative and relative
 * references for its own origin; inside the dashboard frame they must stay under the capability
 * prefix, or a stylesheet asks the dashboard root and the page arrives unstyled on someone else's
 * URL. HTML, CSS and JavaScript module references are moved to that prefix; external URLs and
 * fragments are left as the site wrote them. The rewrite carries no review id, credential or
 * frozen content: it only makes one running working copy reachable through this origin.
 */

export type LiveRewrite = {
  /** The capability prefix, without a trailing slash: `/c/<customer>/site/<site>/live/<token>`. */
  prefix: string;
  /** The workspace's mount header (`/v1/workspace/live`), when it reports one. */
  mount?: string | null;
  /** The site route the document/file is being served for, used to resolve relative URLs. */
  route?: string;
};

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function cleanMount(mount: string | null | undefined): string {
  const value = (mount ?? "").trim().replace(/\/+$/, "");
  if (!value) return "";
  return value.startsWith("/") ? value : `/${value}`;
}

function ignore(raw: string): boolean {
  const url = raw.trim();
  return (
    !url ||
    url.startsWith("#") ||
    EXTERNAL.test(url) ||
    /^javascript:/i.test(url)
  );
}

/** One site URL resolved from the route being served, with the workspace mount removed. */
function siteUrl(raw: string, baseRoute: string, mount: string): URL | null {
  if (ignore(raw)) return null;
  let parsed: URL;
  try {
    const route = baseRoute.startsWith("/") ? baseRoute : `/${baseRoute}`;
    parsed = new URL(raw.trim(), `https://site.invalid${route}`);
  } catch {
    return null;
  }
  if (parsed.origin !== "https://site.invalid") return null;
  let path = parsed.pathname || "/";
  if (mount) {
    if (path === mount) path = "/";
    else if (path.startsWith(`${mount}/`)) path = path.slice(mount.length);
  }
  parsed.pathname = path.startsWith("/") ? path : `/${path}`;
  return parsed;
}

function underPrefix(parsed: URL, prefix: string): string {
  const path = parsed.pathname === "/" ? "/" : parsed.pathname;
  return `${prefix}${path}${parsed.search}${parsed.hash}`;
}

function mapUrl(raw: string, options: LiveRewrite, route: string): string {
  const parsed = siteUrl(raw, route, cleanMount(options.mount));
  return parsed ? underPrefix(parsed, options.prefix) : raw;
}

function mapSrcset(value: string, options: LiveRewrite, route: string): string {
  if (value.includes("data:")) return value;
  return value
    .split(",")
    .map((candidate) => candidate.trim())
    .filter(Boolean)
    .map((candidate) => {
      const [url = "", ...descriptor] = candidate.split(/\s+/);
      return [mapUrl(url, options, route), ...descriptor].join(" ");
    })
    .join(", ");
}

function rewriteCss(css: string, options: LiveRewrite, route: string): string {
  return css
    .replace(
      /url\((["']?)([^)"']+)\1\)/gi,
      (_whole, quote: string, url: string) => {
        return `url(${quote}${mapUrl(url, options, route)}${quote})`;
      },
    )
    .replace(
      /(@import\s+)(["'])([^"']+)\2/gi,
      (_whole, start: string, quote: string, url: string) => {
        return `${start}${quote}${mapUrl(url, options, route)}${quote}`;
      },
    );
}

function mapSpecifier(
  specifier: string,
  options: LiveRewrite,
  route?: string,
): string {
  const trimmed = specifier.trim();
  if (ignore(trimmed)) return specifier;
  const mount = cleanMount(options.mount);
  const root = trimmed.startsWith(`${mount}/`) || trimmed === mount;
  if (trimmed.startsWith("/") || root) {
    const absolute = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    let path = absolute;
    if (mount) {
      if (path === mount) path = "/";
      else if (path.startsWith(`${mount}/`)) path = path.slice(mount.length);
    }
    return `${options.prefix}${path}`;
  }
  if (route && !EXTERNAL.test(trimmed)) {
    const parsed = siteUrl(trimmed, route, mount);
    if (parsed) return underPrefix(parsed, options.prefix);
  }
  return specifier;
}

/**
 * Rewrite root-relative module specifiers and `new URL()` references in JavaScript.
 *
 * `route` is passed only for inline scripts, whose relative imports would otherwise resolve
 * against the dashboard's own path rather than the site route; a module file keeps its relative
 * imports, because its URL already sits under the capability prefix.
 */
export function rewriteLiveModule(
  code: string,
  options: LiveRewrite,
  route?: string,
): string {
  return code
    .replace(
      /(\bfrom\s*)(["'])([^"']+)\2/g,
      (_whole, start: string, quote: string, spec: string) => {
        return `${start}${quote}${mapSpecifier(spec, options, route)}${quote}`;
      },
    )
    .replace(
      /(\bimport\s*)(["'])([^"']+)\2/g,
      (_whole, start: string, quote: string, spec: string) => {
        return `${start}${quote}${mapSpecifier(spec, options, route)}${quote}`;
      },
    )
    .replace(
      /(\bimport\s*\(\s*)(["'])([^"']+)\2/g,
      (_whole, start: string, quote: string, spec: string) => {
        return `${start}${quote}${mapSpecifier(spec, options, route)}${quote}`;
      },
    )
    .replace(
      /(\bnew\s+URL\s*\(\s*)(["'])([^"']+)\2/g,
      (_whole, start: string, quote: string, spec: string) => {
        return `${start}${quote}${mapSpecifier(spec, options, route)}${quote}`;
      },
    );
}

function rewriteAttribute(
  html: string,
  pattern: RegExp,
  options: LiveRewrite,
  route: string,
): string {
  return html.replace(
    pattern,
    (whole: string, before: string, quote: string, raw: string) => {
      const mapped = mapUrl(raw, options, route);
      return mapped === raw ? whole : `${before}${quote}${mapped}${quote}`;
    },
  );
}

/** Rewrite one HTML document of the running working copy for its capability frame. */
export function rewriteLiveHtml(html: string, options: LiveRewrite): string {
  const route = options.route ?? "/";
  const htmlAttrs = /^([\s\S]*?)(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/i;
  const scripts: string[] = [];
  const sentinel = (code: string) =>
    `\u0000live-script-${scripts.push(code) - 1}\u0000`;
  // Preserve script bodies while attributes are rewritten; inline module imports are rewritten
  // afterwards against the route, unlike external module files whose own URL is under the prefix.
  let out = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, (block) => {
    const match = htmlAttrs.exec(block);
    if (!match) return block;
    const open = match[2]!;
    const body = match[3]!;
    const hasSrc = /\ssrc\s*=/i.test(open);
    const rewritten = hasSrc ? body : rewriteLiveModule(body, options, route);
    return `${match[1]}${open}${sentinel(rewritten)}${match[4]}`;
  });
  out = rewriteAttribute(
    out,
    /(<a\b[^>]*?\shref\s*=\s*)(["'])([^"']*)\2/gi,
    options,
    route,
  );
  out = rewriteAttribute(
    out,
    /(<form\b[^>]*?\saction\s*=\s*)(["'])([^"']*)\2/gi,
    options,
    route,
  );
  out = rewriteAttribute(
    out,
    /(<link\b[^>]*?\shref\s*=\s*)(["'])([^"']*)\2/gi,
    options,
    route,
  );
  out = rewriteAttribute(
    out,
    /(\s(?:src|poster)\s*=\s*)(["'])([^"']*)\2/gi,
    options,
    route,
  );
  out = out.replace(
    /(\ssrcset\s*=\s*)(["'])([^"']*)\2/gi,
    (whole, before: string, quote: string, value: string) => {
      const mapped = mapSrcset(value, options, route);
      return mapped === value ? whole : `${before}${quote}${mapped}${quote}`;
    },
  );
  out = rewriteCss(out, options, route);
  return out.replace(
    /\u0000live-script-(\d+)\u0000/g,
    (_whole, index: string) => scripts[Number(index)] ?? "",
  );
}

export function rewriteLiveStylesheet(
  css: string,
  options: LiveRewrite,
): string {
  return rewriteCss(css, options, options.route ?? "/");
}

/**
 * The preview is the site, not a facsimile of it — so its own assets have to arrive.
 *
 * The sketch is served from our origin, inside a sandboxed iframe (scripts may run, but the
 * document has an opaque origin and cannot touch the app). An opaque origin is cross-origin for
 * everything, and the thing the browser refuses without CORS is a **font**: her site serves its
 * faces from `/fonts/*.woff2` with no `Access-Control-Allow-Origin`, and the `@font-face` rules
 * live in the hashed stylesheet. The preview therefore showed the header in a fallback face —
 * "she changed the font" when nothing in the change touched a font.
 *
 * So the page's root-relative references go through a proxy on our own origin that answers with
 * `Access-Control-Allow-Origin: *`. A stylesheet is rewritten on the way through, because a
 * `url(/fonts/x.woff2)` inside CSS resolves against the stylesheet's own address; the proxy keeps
 * the site's directory structure, so a relative `url(../fonts/x.woff2)` needs no rewriting.
 */

/** What a page is made of. Nothing else is fetched from a customer's site through our origin. */
const ALLOWED = /\.(?:css|m?js|json|woff2?|ttf|otf|eot|webp|avif|png|jpe?g|gif|svg|ico|mp4|webm)(?:[?#].*)?$/i;

/** The type the proxy answers with, or null to keep the site's own `content-type`. */
export function assetType(path: string): string | null {
  if (/\.css(?:[?#]|$)/i.test(path)) return "text/css; charset=utf-8";
  return null;
}

/**
 * Whether a path holds a whole `..` (or `.`) segment, however many times it is percent-encoded.
 *
 * A path may contain dots without climbing out of anything: a legacy Next build writes its chunks
 * under the route folder that named them — `app/(frontend)/[...slug]/page-<hash>.js` — so refusing
 * every text that contains `..` refused the preview's own hydration and images. Only a segment that
 * is exactly `..` leaves the root. The path parameter Next hands over is already decoded once; one
 * more decode per layer catches a double-encoded climb, and a malformed escape is a literal file
 * name rather than an escape.
 */
function climbs(path: string): boolean {
  let text = path;
  for (let layer = 0; layer < 4; layer += 1) {
    /* A backslash is a segment separator on the runtimes' own filesystems, so it splits here too. */
    if (text.split(/[\\/]/).some((segment) => segment === ".." || segment === ".")) return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(text);
    } catch {
      return false;
    }
    if (decoded === text) return false;
    text = decoded;
  }
  // Still decoding after several layers: refuse rather than guess what the runtime will do.
  return true;
}

/** Whether a path is something a page is built from, and so may be proxied. */
export function proxied(path: string): boolean {
  return ALLOWED.test(path) && !climbs(path);
}

/**
 * Whether a path may be proxied from a *prepared revision*.
 *
 * The extension allowlist above exists because the source is a third party's live site: only files
 * a page is built from belong through our origin. A prepared revision is not third-party — it is
 * one tenant's snapshot served by its own runtime on loopback — and its document asks for paths a
 * production build does not have. The bounds that matter are kept: no escaping the root, no
 * authority, nothing empty, and a size cap further down.
 */
export function bounded(path: string): boolean {
  const text = path.replace(/^\/+/, "");
  return Boolean(text) && text.length <= 400 && !climbs(text) && !text.startsWith("//") && !/^https?:/i.test(text);
}

/**
 * Where the app itself is reachable, for a URL a browser (or Cloudflare's renderer) must follow.
 *
 * The request's own host is the truthful answer where there is a request; outside one — a queued
 * job, a test — there is no address, and this says so rather than inventing one. A caller that
 * cannot get an absolute URL does not take a picture; it does not photograph the wrong thing.
 */
export async function appOrigin(): Promise<string> {
  try {
    const { headers } = await import("next/headers");
    const host = (await headers()).get("host");
    if (host) return `https://${host}`;
  } catch {
    // Outside a request: there is no address to give.
  }
  return "";
}


/**
 * Where one change's proxied assets live, as an absolute URL.
 *
 * It has to be absolute: the preview document carries `<base href="https://the site/">`, so a
 * root-relative `/c/...` would resolve against the customer's site, not ours.
 */
export function assetPrefix(origin: string, customerId: string, proposalId: string): string {
  return `${origin.replace(/\/+$/, "")}/c/${encodeURIComponent(customerId)}/preview/${encodeURIComponent(proposalId)}/asset`;
}

/** A root-relative URL on the site — the only kind the proxy can serve. */
function local(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//");
}

/**
 * Point the page's root-relative references at the proxy; absolute ones already resolve.
 *
 * `href` is rewritten on `<link>` only. An `<a>` is a link the reader clicks, not a file the page
 * is built from: sending it through the proxy would 404 a page under a preview's asset path.
 *
 * `srcset` is rewritten candidate by candidate, and it is not optional: when an image has one the
 * browser chooses from it and ignores `src`, so a root-relative candidate resolves against whoever
 * serves the document and the picture is a broken image in an otherwise perfect preview. Her site
 * carries exactly one such image — the golden lotus in the header.
 */
/** Append the exact review id to a proxied URL, before any fragment and after any query. */
function withReview(url: string, reviewId?: string | null): string {
  if (!reviewId) return url;
  const hashAt = url.indexOf("#");
  const beforeHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const queryAt = beforeHash.indexOf("?");
  const path = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
  const query = queryAt >= 0 ? beforeHash.slice(queryAt + 1) : "";
  const pairs = query
    .split("&")
    .filter((pair) => {
      if (!pair) return false;
      const rawKey = pair.split("=")[0]!;
      let key = rawKey;
      try {
        key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      } catch {
        // A malformed escape is not our review parameter; keep the pair.
      }
      return key !== "r";
    });
  /* The review id is reserved by the asset route: one exact id per URL, never a duplicate and
     never an earlier id that would win the route's first-value lookup. */
  pairs.push(`r=${encodeURIComponent(reviewId)}`);
  return `${path}?${pairs.join("&")}${hash}`;
}

export function rewriteUrls(text: string, prefix: string, reviewId?: string | null): string {
  const map = (url: string) => (local(url) ? withReview(`${prefix}${url}`, reviewId) : url);
  return text
    .replace(/(\s(?:src|poster)=["'])([^"']+)(["'])/gi, (_m, before: string, url: string, after: string) => `${before}${map(url)}${after}`)
    .replace(/(\ssrcset=["'])([^"']*)(["'])/gi, (_m, before: string, value: string, after: string) => `${before}${srcset(value, map)}${after}`)
    .replace(/<link\b[^>]*>/gi, (tag) =>
      tag.replace(/(\shref=["'])([^"']+)(["'])/i, (_m, before: string, url: string, after: string) => `${before}${map(url)}${after}`),
    )
    .replace(/url\((["']?)([^)"']+)\1\)/gi, (_m, quote: string, url: string) => `url(${quote}${map(url)}${quote})`);
}

/** One `srcset` list: each candidate is a URL and an optional descriptor, the list split by commas. */
function srcset(value: string, map: (url: string) => string): string {
  // A data URI carries its own commas, and splitting one would corrupt it. Nothing in it can be
  // root-relative anyway, so a value that holds one is left exactly as it is.
  if (value.includes("data:")) return value;
  return value
    .split(",")
    .map((candidate) => candidate.trim())
    .filter(Boolean)
    .map((candidate) => {
      const [url = "", ...descriptor] = candidate.split(/\s+/);
      return [map(url), ...descriptor].join(" ");
    })
    .join(", ");
}

/** Whether a URL names a path under the workspace preview's mount, and not a sibling prefix. */
function onMount(url: string, mount: string): boolean {
  return url === mount || url.startsWith(`${mount}/`) || url.startsWith(`${mount}?`) || url.startsWith(`${mount}#`);
}

/**
 * A stylesheet is rewritten on the way through, for its root-absolute `url()`s only: a relative
 * one resolves against the proxy's copy of the same path, which is where it is served anyway.
 *
 * The prepared revision's runtime has already moved some root-absolute references under its own
 * preview `mount` (`/v1/workspace/preview/<identity>/…`), while others stay raw (`/fonts/…`). Both
 * kinds point at this proxy once: a mounted URL loses the mount before the proxy prefix is added,
 * and a raw URL gains the prefix directly. Adding the prefix in front of the mount would ask this
 * proxy for a path that starts with the mount and nest it upstream.
 */
export function rewriteStylesheet(css: string, prefix: string, reviewId?: string | null, mount?: string | null): string {
  const rawMount = (mount ?? "").trim().replace(/\/+$/, "");
  const root = rawMount && !rawMount.startsWith("/") ? `/${rawMount}` : rawMount;
  return css.replace(/url\((["']?)([^)"']+)\1\)/gi, (_m, quote: string, url: string) => {
    const trimmed = url.trim();
    const target =
      root && onMount(trimmed, root)
        ? `${prefix}${trimmed.slice(root.length)}`
        : local(trimmed)
          ? `${prefix}${trimmed}`
          : null;
    if (target === null) return `url(${quote}${url}${quote})`;
    return `url(${quote}${withReview(target, reviewId)}${quote})`;
  });
}

/**
 * A module's own imports, from the workspace's preview mount to this proxy.
 *
 * The workspace serves one revision under `/v1/workspace/preview/<identity>` and has already
 * pointed the dev server's root-absolute specifiers at it (`/@id/…`, `/@fs/…`, `/src/…`). That
 * path does not exist here, so every occurrence is moved to this proxy — the same file, through
 * the origin the rest of the page is read from.
 */
export function rewriteModule(code: string, mount: string, prefix: string, reviewId?: string | null): string {
  return rewriteMounted(code, mount, prefix, reviewId);
}

/**
 * Move every reference under `mount` to `prefix`, optionally carrying the exact review id.
 *
 * Used for module source and for the prepared revision's HTML document: a URL that follows the
 * mount runs until the quote, whitespace, closing parenthesis or srcset comma that ends it, so a
 * descriptor (`2x`) stays beside its URL and the review query lands before it. The review id is
 * appended after any query the URL already carries (`?astro&type=style`).
 */
export function rewriteMounted(text: string, mount: string, prefix: string, reviewId?: string | null): string {
  if (!mount) return text;
  if (!reviewId) return text.split(mount).join(prefix);
  const escaped = mount.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escaped}([^"'\\s),<>]*)`, "g");
  return text.replace(pattern, (_whole, rest: string) => withReview(`${prefix}${rest}`, reviewId));
}

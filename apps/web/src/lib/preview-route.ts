/**
 * A route, carried as encoded text.
 *
 * A route is not a string to be decoded and re-encoded as it crosses a URL boundary. `/about/team`
 * and `/about%2Fteam` are two different routes — the first is two segments, the second is one
 * segment whose name holds a slash — and only the caller knows which it means: the site's own link,
 * or the frame reporting the location it is showing. Decoding `%2F` on the way turns one segment
 * into two, and the runtime then 404s the page the site really serves at `/about%2Fteam`.
 *
 * So everywhere a route crosses a URL boundary in the preview it is carried in one canonical form:
 * **an encoded path** — the bytes that stand after the host, with `/` as a separator and a literal
 * slash inside a segment written `%2F`. The frame's `path` query value therefore carries an encoded
 * path, so `%2F` survives the crossing: it is one segment to the runtime, not a separator.
 *
 * Canonical also means idempotent: text already in this form comes back unchanged, so a value can be
 * encoded at each boundary it crosses without ever being encoded twice.
 */

/** What may stand in a path as it is: RFC 3986's pchar set, plus the separator itself. */
const PATH_SAFE = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/]$/;
/** What may stand in a query carried inside another query value: neither `&` nor `=` may be raw. */
const QUERY_SAFE = /^[A-Za-z0-9\-._~]$/;

/**
 * Text escaped exactly once: an escape that is already complete is kept (which is what makes this
 * idempotent), a lone `%` is a per cent sign rather than the start of somebody else's escape, and
 * anything else that would change the meaning of what carries it is escaped.
 */
function escapeOnce(text: string, safe: RegExp): string {
  return text.replace(/%[0-9A-Fa-f]{2}|./gsu, (part) => {
    if (part.length === 3) return part.toUpperCase();
    if (safe.test(part)) return part;
    try {
      return encodeURIComponent(part);
    } catch {
      // A lone surrogate is not a character a route can carry, and cannot be encoded.
      return "%EF%BF%BD";
    }
  });
}

/** One segment: escaped as it needs to be, and a `.`/`..` segment that would climb out is not one. */
function encodeSegment(segment: string): string {
  return segment === "." || segment === ".." ? segment.replace(/\./g, "%2E") : escapeOnce(segment, PATH_SAFE);
}

/**
 * The canonical encoded form of a route, and of any query it carries.
 *
 * Slashes stay separators — what one segment is belongs to the caller, not to this function — while
 * a `%` that would otherwise start an escape, a `#`, a `?`, a space or a character outside ASCII is
 * escaped exactly once. A query behind `?` is escaped as well, so its own `&`, `=` and `?` survive
 * being carried inside another query value; `splitRoute` decodes it back to the query a URL asks for.
 */
export function encodeRoute(route: string): string {
  const cut = route.indexOf("?");
  const path = cut < 0 ? route : route.slice(0, cut);
  const query = cut < 0 ? "" : route.slice(cut + 1);
  const encoded = path.split("/").map(encodeSegment).join("/");
  return query ? `${encoded}?${escapeOnce(query, QUERY_SAFE)}` : encoded;
}

/**
 * A route as the value of the frame's `path` query parameter.
 *
 * The canonical encoded path is itself text placed inside another URL's query, so its `%` escapes
 * must be escaped once more for the outer query (`/about%2Fteam` becomes `%2Fabout%252Fteam`).
 * Next normalizes a request URL's query through URLSearchParams, and a value put there raw would
 * have its `%2F` decoded into a separator before the frame route ever sees it. The frame reads
 * this outer layer back with one decode and hands the runtime the canonical encoded path.
 */
export function encodeRouteQuery(route: string): string {
  return encodeURIComponent(encodeRoute(route));
}

/**
 * A route read off a URL boundary: this site's path, in canonical form, or the root page.
 *
 * A route belongs to one site, so a value that does not start at the root — or that starts at a
 * second host (`//`) — is the root page, as it has always been. Nothing is decoded here.
 */
function routeOf(asked: string | null | undefined): string {
  const candidate = asked ?? "/";
  if (!candidate.startsWith("/") || candidate.startsWith("//")) return "/";
  return encodeRoute(candidate);
}

/**
 * The frame's `path` value, as the route and the query it is made of.
 *
 * `route` is canonical encoded text, ready to be put in a URL's path exactly as it stands; `query`
 * is the query a URL is asked for, so it is the one place the transport escaping comes back off.
 */
export function splitRoute(asked: string | null | undefined): { route: string; query: string } {
  const value = asked ?? "/";
  const cut = value.indexOf("?");
  const route = routeOf(cut < 0 ? value : value.slice(0, cut));
  if (cut < 0) return { route, query: "" };
  try {
    return { route, query: decodeURIComponent(value.slice(cut + 1)) };
  } catch {
    return { route, query: value.slice(cut + 1) };
  }
}

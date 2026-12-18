import { canSee, type Session } from "./session";

/**
 * The request path the middleware records for server components, because a server component
 * cannot otherwise know which URL it is rendering. It is what lets a request that is only
 * waiting for Clerk's session return to the page that person asked for instead of the home.
 */
export const REQUEST_PATH_HEADER = "x-platform-request-path";

/**
 * A page someone is allowed to come back to after the session settles: an internal /c/ path,
 * with no Next RSC cache-buster and nothing that could point off this site.
 */
export function safeReturnPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return null;
  let url: URL;
  try {
    url = new URL(raw, "https://platform.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "https://platform.invalid") return null;
  if (!/^\/c\/[^/]+(?:\/|$)/.test(url.pathname)) return null;
  url.searchParams.delete("_rsc");
  return `${url.pathname}${url.search}`;
}

/** The requested path if this session can see the account it names; otherwise null. */
export function nextPathFor(session: Session, next: string | null | undefined): string | null {
  const path = safeReturnPath(next);
  if (!path) return null;
  const match = path.match(/^\/c\/([^/?#]+)/);
  if (!match) return null;
  let customerId: string;
  try {
    customerId = decodeURIComponent(match[1]!);
  } catch {
    customerId = match[1]!;
  }
  return canSee(session, customerId) ? path : null;
}

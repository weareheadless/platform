import { auth } from "@clerk/nextjs/server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { customerForOrganization, userProfile } from "./accounts";
import { db } from "./db";
import { marketingOwnerAuthority, type MarketingOwnerAuthority, type RequestIdentity } from "./marketing-owner";
import { requireSetting, setting } from "./env";
import { nextPathFor, REQUEST_PATH_HEADER, safeReturnPath } from "./return-path";
import { SESSION_COOKIE, canSee as canSeeCustomer, verifySessionValue, type Session } from "./session";

export async function sessionSecret(): Promise<string> {
  return requireSetting("SESSION_SECRET");
}

/** How long this isolate remembers an administrator decision, and how long a retry waits. */
const DECISION_TTL_MS = 30 * 60_000;
const RETRY_MS = 120;
const decisions = new Map<string, { at: number; decision: { email: string; name: string } | null }>();

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Who is asking, and how far the request has got: three separate facts, because right after
 * sign-up they disagree for a moment. The browser holds a Clerk session the server cannot verify
 * yet (the handshake is one request behind) and a new organisation's customer row is written on
 * first arrival. A page that only asked "session or nothing" had to guess, and guessed wrong.
 */
export type Viewer = {
  /** The app's session: the operator, or a customer placed in one. */
  session: Session | null;
  /** The Clerk user behind this request, even when no customer is placed yet. */
  userId: string | null;
  /** The Clerk organisation active for this request, if any. */
  orgId: string | null;
};

/**
 * Whether this Clerk user is a platform administrator: one of their *verified* email addresses
 * is on PLATFORM_ADMIN_EMAILS (case-insensitive). An address they have not proven is never
 * trusted, so signing up with an administrator's address is not enough. The addresses come from
 * Clerk, cached per isolate (see userProfile), so this is not one API call per request.
 *
 * `"unknown"` is not `null`: null is a real answer ("this user is a customer"), while unknown
 * means the lookup failed and nothing is remembered. The two must not be collapsed — a Clerk call
 * that times out once would otherwise turn the operator into a customer for that one request, and
 * the pages, seeing a customer where the owner of the app was, send them somewhere else entirely.
 */
async function platformAdmin(userId: string): Promise<{ email: string; name: string } | null | "unknown"> {
  const allowed = new Set(
    ((await setting("PLATFORM_ADMIN_EMAILS")) ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
  if (!allowed.size) return null;
  const held = decisions.get(userId);
  if (held && Date.now() - held.at < DECISION_TTL_MS) return held.decision;
  let profile: Awaited<ReturnType<typeof userProfile>>;
  try {
    profile = await userProfile(userId);
  } catch (error) {
    // Clerk unreachable. An ordinary customer for a request that has never resolved this user
    // before would be a guess, and it is the guess that moves an operator off the page they were
    // working on; what this isolate already answered is the better answer.
    console.error("[auth] platform administrator lookup", error instanceof Error ? error.message : error);
    return held ? held.decision : "unknown";
  }
  const match = profile.emails.find((entry) => entry.verified && allowed.has(entry.email.toLowerCase()));
  const decision = match ? { email: match.email, name: profile.name } : null;
  decisions.set(userId, { at: Date.now(), decision });
  return decision;
}

/**
 * Who is asking: a platform administrator (a Clerk user with a verified admin email, or the
 * legacy password cookie) or a customer signed in with Clerk. A Clerk user works inside their
 * active organisation, which is one customer; without one they have no customer yet (they name
 * their business at /start).
 */
export async function readViewer(): Promise<Viewer> {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  if (value) {
    try {
      const operator = await verifySessionValue(value, await sessionSecret());
      if (operator) return { session: operator, userId: operator.sub, orgId: null };
    } catch {
      // fall through to Clerk
    }
  }
  const { userId, orgId } = await auth();
  if (!userId) return { session: null, userId: null, orgId: null };
  // An administrator by verified email sees every customer, whatever organisation is active.
  let admin = await platformAdmin(userId);
  if (admin === "unknown") {
    // One more look before saying so: the miss is Clerk's, not the person's, and a single retry
    // is most of the difference between "the owner is a customer now" and "the role is not known
    // yet". Never a customer by default.
    await pause(RETRY_MS);
    admin = await platformAdmin(userId);
  }
  if (admin === "unknown") {
    /* Signed in, role unresolved: no session, so the pages wait on /start and retry, rather than
       sending this person into a customer lane that is not theirs. */
    return { session: null, userId, orgId: orgId ?? null };
  }
  if (admin) {
    return {
      session: { sub: userId, role: "operator", email: admin.email, name: admin.name, exp: Math.floor(Date.now() / 1000) + 60 },
      userId,
      orgId: orgId ?? null,
    };
  }
  // A new organisation's customer row is written on first arrival. If that write (or the read of
  // it) fails, the request carries no customer instead of failing the whole page; /start then
  // waits and retries rather than sending the viewer back here.
  const customerId = orgId
    ? await customerForOrganization(orgId).catch((error: unknown) => {
        console.error("[auth] customer for organisation", error instanceof Error ? error.message : error);
        return undefined;
      })
    : undefined;
  return {
    session: { sub: userId, role: "customer", customerId, exp: Math.floor(Date.now() / 1000) + 60 },
    userId,
    orgId: orgId ?? null,
  };
}

export async function readSession(): Promise<Session | null> {
  return (await readViewer()).session;
}

/**
 * The signed-in customer's Clerk identity for this business, or null for an operator, a viewer of
 * another business, or a request whose Clerk read disagrees with the session it resolved.
 */
async function customerIdentity(customerId: string): Promise<RequestIdentity | null> {
  const viewer = await readViewer();
  if (viewer.session?.role !== "customer" || viewer.session.customerId !== customerId || !viewer.userId || !viewer.orgId) return null;
  const { orgId, userId } = await auth();
  if (orgId !== viewer.orgId || userId !== viewer.userId) return null;
  return { userId: viewer.userId, orgId: viewer.orgId };
}

/**
 * Marketing owner commands require the business's explicit, current designation (see
 * lib/marketing-owner.ts), checked against Clerk membership now. The organisation's admin role
 * alone is not authority; without a designation Marketing is read-only.
 */
export async function readMarketingOwner(customerId: string): Promise<MarketingOwnerAuthority | null> {
  const identity = await customerIdentity(customerId);
  if (!identity) return null;
  // An unreadable grant (D1 error, migration not yet applied) is no authority: Marketing stays readable.
  const authority = await marketingOwnerAuthority(await db(), customerId, identity).catch((error: unknown) => {
    console.error("[auth] marketing owner", error instanceof Error ? error.message : error);
    return null;
  });
  // The exact grant travels with every command, and each write is fenced on it in D1.
  return authority;
}

/** The signed-in customer's identity for this business, for actions that check their own rule. */
export async function readCustomerIdentity(customerId: string): Promise<RequestIdentity | null> {
  return customerIdentity(customerId);
}

/**
 * Whether the browser carries a Clerk session this request could not read yet: right after
 * sign-up or sign-in the cookie exchange is one request behind the server's view. Sending such a
 * request to /sign-in is what made the loop, because Clerk's own component sends a signed-in
 * browser straight back to /start. Those requests wait on /start instead.
 *
 * These are the same signals Clerk's browser client uses to decide it is signed in, so the server
 * and the client cannot disagree about it: `__client_uat` is `0` once a browser signs out. A
 * session that expired without a sign-out still reads as "possibly signed in" here, which costs a
 * wait on /start, where the Sign in / Sign out control is one click away.
 */
export async function clerkSessionArriving(): Promise<boolean> {
  const jar = await cookies();
  return jar.has("__session") || jar.has("__clerk_handshake") || (jar.get("__client_uat")?.value ?? "0") !== "0";
}

/**
 * Where a session belongs. Every redirect in the app points through here, so a page never sends a
 * viewer somewhere that sends them back: the destination accepts exactly the state that chose it.
 */
export function homeFor(session: Session): string {
  if (session.role === "operator") return "/c/all/feed";
  return session.customerId ? `/c/${session.customerId}/feed` : "/start";
}

/**
 * Where to send a session that is now resolved. When it was waiting for Clerk on the way to a
 * page, it goes back to that page (if this session can see it) instead of being dropped on its
 * home. A click on Jobs or SEO is a navigation to that page, not a request to go to the feed.
 */
export function destinationFor(session: Session, next?: string | null): string {
  return nextPathFor(session, next) ?? homeFor(session);
}

/** The path currently being rendered, recorded by the middleware for this request. */
async function requestedPath(): Promise<string | null> {
  try {
    const list = await headers();
    return safeReturnPath(list.get(REQUEST_PATH_HEADER));
  } catch {
    return null;
  }
}

/** A page calls this, not a wrapper around every query. */
export async function requireSession(): Promise<Session> {
  /* One unreadable request must not take a signed-in person off the page they were working on.
     The reported failure: while a turn was running, the page's own poll was read as signed out,
     the poll sent the owner to /start, and /start resolved the session on its next look and sent
     them to the feed — mid-edit, with the design window reloaded. The read is retried once, and
     only a session that is really not there is redirected. */
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const viewer = await readViewer();
    if (viewer.session) return viewer.session;
    if (attempt === 0) await pause(RETRY_MS);
  }
  // /start is the only page that can absorb every state this request may still turn out to be in.
  // It also carries the page that asked, so resolving the session returns there instead of to home.
  if (await clerkSessionArriving()) {
    const next = await requestedPath();
    redirect(next ? `/start?next=${encodeURIComponent(next)}` : "/start");
  }
  redirect("/sign-in");
}

export async function requireAccess(customerId: string): Promise<Session> {
  const session = await requireSession();
  // A refused viewer goes home, not to a page that would send them here again: the operator's home
  // is the customer list, a customer's home is their own website. A customer's home never shows
  // another customer's data, because `homeFor` only ever names the customer in their own session.
  if (!canSeeCustomer(session, customerId)) {
    /* Said out loud because this redirect takes a signed-in person off the page they were on: if
       it happens while they are working, the log is the only record of which request did it. */
    let path = "";
    try {
      const list = await headers();
      path = `${list.get("x-forwarded-proto") ?? "https"}://${list.get("host") ?? ""}${list.get("x-forwarded-uri") ?? ""}`;
    } catch {
      // A page that cannot say where it was still logs the person and the target.
    }
    console.warn(
      `[auth] ${customerId} not visible to ${session.role}${session.customerId ? `:${session.customerId}` : ""} on ${path || "(unknown request)"} — redirected to ${homeFor(session)}`,
    );
    redirect(homeFor(session));
  }
  return session;
}

/**
 * After sign-up or sign-in: a person works inside one business (a Clerk organisation, which is
 * one customer). Without one, they name their business here; with one, they go to their site.
 *
 * This page is also where a request waits while Clerk's session is still arriving (the browser
 * has the cookie, the server cannot verify it yet) or while the new organisation's customer row
 * is being written. It waits in place and re-asks: it must never send a viewer somewhere that
 * sends them back, or the two make a redirect loop.
 */
import { OrganizationList, SignOutButton } from "@clerk/nextjs";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import "@/components/setup-workspace.css";
import { RefreshWhile } from "@/components/refresh-while";
import { clerkSessionArriving, destinationFor, readViewer } from "@/lib/auth";

/** The screen a viewer gets while the app cannot place them yet; it re-asks every 1.5 s. */
function SettingUp({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="auth-page setup-workspace" aria-live="polite">
      <RefreshWhile />
      <h1 className="auth-title">{signedIn ? "Setting up your account…" : "Signing you in…"}</h1>
      <p className="auth-lead">
        {signedIn
          ? "We're creating your business. This takes a moment; the page moves on by itself."
          : "One moment while your sign-in finishes."}
      </p>
      {/* Always offer the way out: if a browser's sign-in never arrives, waiting here must not be
          the only thing a person can do. Clerk's button needs a signed-in browser to appear. */}
      {signedIn ? (
        <SignOutButton redirectUrl="/sign-in">
          <button className="btn-quiet" type="button">
            Use another account
          </button>
        </SignOutButton>
      ) : (
        <Link className="btn-quiet" href="/sign-in">
          Sign in instead
        </Link>
      )}
    </div>
  );
}

export default async function StartPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const viewer = await readViewer();
  const query = await searchParams;
  const next = typeof query.next === "string" ? query.next : query.next?.[0];
  // Placed (the operator, or a customer in their own company): the page that sent them here,
  // when there was one and they can see it; otherwise their home. Without a company this page
  // is already home, so it never redirects.
  const home = viewer.session ? destinationFor(viewer.session, next) : "/start";
  if (home !== "/start") redirect(home);

  // Signed in, in a company, but the customer row is not readable yet: wait here and retry rather
  // than send the viewer to /c/<id>, which could only send them back.
  if (viewer.userId && viewer.orgId) return <SettingUp signedIn />;

  // No user the server can see yet, but the browser carries Clerk's session: it arrives on the
  // next request. Clerk's sign-in component would send this browser straight back to /start.
  if (!viewer.userId && (await clerkSessionArriving())) return <SettingUp signedIn={false} />;

  // Genuinely signed out: ask for a sign-in, which this request cannot bounce back.
  if (!viewer.userId) redirect("/sign-in");

  // Signed in without a company: this is the step that names it.
  return (
    <div className="auth-page setup-workspace">
      <h1 className="auth-title">Choose a business</h1>
      <p className="auth-lead">Select an existing business or create one to continue.</p>
      <Suspense>
        <OrganizationList hidePersonal afterCreateOrganizationUrl="/start" afterSelectOrganizationUrl="/start" />
      </Suspense>
    </div>
  );
}

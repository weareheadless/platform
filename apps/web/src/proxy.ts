/**
 * Clerk reads its session on every request; pages decide access themselves (readSession,
 * requireAccess), so the middleware stays bare. Internal app-to-app routes use their own
 * bearer token and the public portfolio route is public by construction; both are deliberately
 * outside Clerk: they never read a user cookie or set up a session handshake.
 */
import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { REQUEST_PATH_HEADER } from "./lib/return-path";

export default clerkMiddleware((_auth, request) => {
  // A server component cannot read its own URL. Record it so a request that has to wait for
  // Clerk's session (for example an RSC navigation with an expired token) can return to this
  // page after /start resolves the session, instead of landing on the home feed.
  const headers = new Headers(request.headers);
  headers.set(REQUEST_PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.next({ request: { headers } });
});

export const config = {
  matcher: [
    // Skip Next internals, internal/public APIs, the public JWKS and static files, unless found
    // in search params. `/.well-known/` is public by construction (tenant-assertion JWKS).
    "/((?!api/(?:internal|public)|\\.well-known/|_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/((?!api/(?:internal|public)|\\.well-known/)(?:api|trpc).*)",
  ],
};

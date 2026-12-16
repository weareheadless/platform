/**
 * Clerk reads its session on every request; pages decide access themselves (readSession,
 * requireAccess), so the middleware stays bare. Internal app-to-app routes use their own
 * bearer token and the public portfolio route is public by construction; both are deliberately
 * outside Clerk: they never read a user cookie or set up a session handshake.
 */
import { clerkMiddleware } from "@clerk/nextjs/server";

export default clerkMiddleware();

export const config = {
  matcher: [
    // Skip Next internals, internal/public APIs, the public JWKS and static files, unless found
    // in search params. `/.well-known/` is public by construction (tenant-assertion JWKS).
    "/((?!api/(?:internal|public)|\\.well-known/|_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/((?!api/(?:internal|public)|\\.well-known/)(?:api|trpc).*)",
  ],
};

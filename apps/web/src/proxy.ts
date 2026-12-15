/**
 * Clerk reads its session on every request; pages decide access themselves (readSession,
 * requireAccess), so the middleware stays bare. Internal app-to-app routes use their own
 * bearer token and are deliberately outside Clerk: they never read a user cookie or set up a
 * session handshake.
 */
import { clerkMiddleware } from "@clerk/nextjs/server";

export default clerkMiddleware();

export const config = {
  matcher: [
    // Skip Next internals, internal app-to-app APIs and static files, unless found in search params
    "/((?!api/internal|_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/((?!api/internal)(?:api|trpc).*)",
  ],
};

/**
 * Single sign-on from app.weareheadless.com into this site's admin.
 *
 * The platform links here with a short-lived token for this site. The token is verified,
 * kept in an HttpOnly cookie, and the browser goes on to the admin, where the
 * weareheadless auth provider reads the cookie on every request.
 */
import type { APIRoute } from "astro";

import { COOKIE, verifyPlatformToken, type WeareheadlessAuthConfig } from "../auth/weareheadless";
import { platformAuth } from "../auth/config";

export const prerender = false;

const MAX_AGE_SECONDS = 8 * 60 * 60;

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
	const token = url.searchParams.get("t");
	if (!token) return new Response("Missing token", { status: 400 });
	try {
		await verifyPlatformToken(token, platformAuth as WeareheadlessAuthConfig);
	} catch {
		return new Response("This sign-in link is not valid or has expired. Open the site again from weareheadless.", {
			status: 401,
			headers: { "content-type": "text/plain; charset=utf-8" },
		});
	}
	cookies.set(COOKIE, token, { path: "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: MAX_AGE_SECONDS });
	const next = url.searchParams.get("next");
	return redirect(next && next.startsWith("/") && !next.startsWith("//") ? next : "/_emdash/admin", 302);
};

/**
 * Single sign-on from app.weareheadless.com into this site's admin.
 *
 * The platform links here with a one-time code: a platform token for this site, valid for a
 * minute, marked `use: "sso"` and carrying a jti. It is accepted once; then the site sets its
 * own signed session cookie (src/auth/session.ts) and goes on to the admin.
 */
import type { APIRoute } from "astro";

import { platformAuth } from "../auth/config";
import { runtimeDb, SESSION_COOKIE, SESSION_SECONDS, signSession, useOnce } from "../auth/session";
import { verifyPlatformToken, type WeareheadlessAuthConfig } from "../auth/weareheadless";

export const prerender = false;

const refuse = () =>
	new Response("This sign-in link is not valid, has expired or was already used. Open the editor again from weareheadless.", {
		status: 401,
		headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
	});

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
	const code = url.searchParams.get("t");
	if (!code) return new Response("Missing sign-in code", { status: 400 });
	let payload;
	try {
		payload = await verifyPlatformToken(code, platformAuth as WeareheadlessAuthConfig);
	} catch {
		return refuse();
	}
	const email = typeof payload.email === "string" ? payload.email : null;
	if (payload.use !== "sso" || typeof payload.jti !== "string" || !payload.exp || !email) return refuse();
	const db = runtimeDb();
	if (!db) return new Response("The site is starting; try again in a moment.", { status: 503 });
	if (!(await useOnce(db, payload.jti, payload.exp))) return refuse();

	const role = typeof payload.role === "number" ? payload.role : (platformAuth.defaultRole ?? 40);
	const session = await signSession(db, { email, name: typeof payload.name === "string" ? payload.name : email, role, sub: typeof payload.sub === "string" ? payload.sub : undefined });
	cookies.set(SESSION_COOKIE, session, { path: "/", httpOnly: true, secure: true, sameSite: "none", partitioned: true, maxAge: SESSION_SECONDS });
	cookies.delete("wh_auth", { path: "/" });
	const next = url.searchParams.get("next");
	return redirect(next && next.startsWith("/") && !next.startsWith("//") ? next : "/_emdash/admin", 302);
};

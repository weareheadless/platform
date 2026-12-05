/**
 * Sign-in from app.weareheadless.com.
 *
 * Every hosted site trusts one issuer, the platform, through one public key that is the
 * same for every site (shell configuration). A token is valid for one site only: its
 * audience must equal this Worker's SITE_ID. The platform sends the token in the
 * `x-weareheadless-auth` header for API calls. A person in the admin carries the site's own
 * session cookie instead, set by /wh-sso from a one-time code (src/auth/session.ts).
 *
 * The first identity verified on a fresh site becomes its administrator (EmDash's own
 * rule for external providers); later identities get the role the token states.
 */
import { env } from "cloudflare:workers";
import type { AuthResult } from "emdash";
import { importJWK, jwtVerify, type JWK } from "jose";

import { runtimeDb, SESSION_COOKIE, verifySession } from "./session";

export type WeareheadlessAuthConfig = {
	issuer: string;
	publicJwk: JWK;
	defaultRole?: number;
	autoProvision?: boolean;
	syncRoles?: boolean;
};

export const HEADER = "x-weareheadless-auth";

const ROLES = new Set([10, 20, 30, 40, 50]);
let keyPromise: Promise<CryptoKey | Uint8Array> | null = null;

function siteId(): string {
	const value = (env as unknown as Record<string, unknown>).SITE_ID;
	if (typeof value !== "string" || !value) throw new Error("SITE_ID is not set on this Worker");
	return value;
}

function readCookie(request: Request, name: string): string | null {
	for (const part of (request.headers.get("cookie") ?? "").split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key === name) return decodeURIComponent(rest.join("="));
	}
	return null;
}

export async function verifyPlatformToken(token: string, config: WeareheadlessAuthConfig) {
	keyPromise ??= importJWK(config.publicJwk, "ES256");
	const { payload } = await jwtVerify(token, await keyPromise, {
		issuer: config.issuer,
		audience: siteId(),
		algorithms: ["ES256"],
	});
	return payload;
}

export async function authenticate(request: Request, rawConfig: unknown): Promise<AuthResult> {
	const config = rawConfig as WeareheadlessAuthConfig;
	const header = request.headers.get(HEADER)?.trim();
	if (header) {
		const payload = await verifyPlatformToken(header, config);
		// A sign-in code is spent at /wh-sso, never used as an API credential.
		if (payload.use === "sso") throw new Error("A sign-in code is not an API token");
		const email = typeof payload.email === "string" ? payload.email : null;
		if (!email) throw new Error("Token has no email");
		const role = typeof payload.role === "number" && ROLES.has(payload.role) ? payload.role : (config.defaultRole ?? 40);
		return { email, name: typeof payload.name === "string" ? payload.name : email, role, subject: typeof payload.sub === "string" ? payload.sub : undefined };
	}
	const cookie = readCookie(request, SESSION_COOKIE);
	const db = cookie ? runtimeDb() : null;
	const who = cookie && db ? await verifySession(db, cookie) : null;
	if (!who) throw new Error("Not signed in: open the editor from weareheadless");
	return { email: who.email, name: who.name, role: ROLES.has(who.role) ? who.role : (config.defaultRole ?? 40), subject: who.sub };
}

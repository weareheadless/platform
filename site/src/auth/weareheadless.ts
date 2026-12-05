/**
 * Sign-in from app.weareheadless.com.
 *
 * Every hosted site trusts one issuer, the platform, through one public key that is the
 * same for every site (shell configuration). A token is valid for one site only: its
 * audience must equal this Worker's SITE_ID. The platform sends the token in the
 * `x-weareheadless-auth` header for API calls, or the browser carries it in the
 * `wh_auth` cookie set by /wh-sso for single sign-on into the admin.
 *
 * The first identity verified on a fresh site becomes its administrator (EmDash's own
 * rule for external providers); later identities get the role the token states.
 */
import { env } from "cloudflare:workers";
import type { AuthResult } from "emdash";
import { importJWK, jwtVerify, type JWK } from "jose";

export type WeareheadlessAuthConfig = {
	issuer: string;
	publicJwk: JWK;
	defaultRole?: number;
	autoProvision?: boolean;
	syncRoles?: boolean;
};

export const HEADER = "x-weareheadless-auth";
export const COOKIE = "wh_auth";

const ROLES = new Set([10, 20, 30, 40, 50]);
let keyPromise: Promise<CryptoKey | Uint8Array> | null = null;

function siteId(): string {
	const value = (env as unknown as Record<string, unknown>).SITE_ID;
	if (typeof value !== "string" || !value) throw new Error("SITE_ID is not set on this Worker");
	return value;
}

function readToken(request: Request): string | null {
	const header = request.headers.get(HEADER);
	if (header) return header.trim();
	const cookie = request.headers.get("cookie") ?? "";
	for (const part of cookie.split(";")) {
		const [name, ...rest] = part.trim().split("=");
		if (name === COOKIE) return decodeURIComponent(rest.join("="));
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
	const token = readToken(request);
	if (!token) throw new Error("No weareheadless token on the request");
	const payload = await verifyPlatformToken(token, config);
	const email = typeof payload.email === "string" ? payload.email : null;
	if (!email) throw new Error("Token has no email");
	const role = typeof payload.role === "number" && ROLES.has(payload.role) ? payload.role : (config.defaultRole ?? 40);
	return {
		email,
		name: typeof payload.name === "string" ? payload.name : email,
		role,
		subject: typeof payload.sub === "string" ? payload.sub : undefined,
	};
}

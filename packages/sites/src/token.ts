/**
 * Platform tokens for hosted sites: ES256 JWTs the site's auth provider verifies
 * (site/src/auth/weareheadless.ts). One key for every site; the audience is the site id.
 */
export const ISSUER = "https://app.weareheadless.com";

export type SigningJwk = JsonWebKey & { kid?: string };

const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

function b64url(bytes: Uint8Array | string): string {
	const data = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
	let binary = "";
	for (const byte of data) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type SiteIdentity = { email: string; name?: string; role?: number };

export async function siteToken(jwk: SigningJwk, siteId: string, who: SiteIdentity, ttlSeconds = 300, extra: Record<string, unknown> = {}): Promise<string> {
	const cacheKey = `${jwk.kid}:${jwk.x}`;
	let key = keys.get(cacheKey);
	if (!key) {
		const { kid: _kid, alg: _alg, ...material } = jwk as SigningJwk & { alg?: string };
		key = crypto.subtle.importKey("jwk", material, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
		keys.set(cacheKey, key);
	}
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(JSON.stringify({ alg: "ES256", kid: jwk.kid, typ: "JWT" }));
	const payload = b64url(
		JSON.stringify({
			iss: ISSUER,
			aud: siteId,
			sub: who.email,
			email: who.email,
			name: who.name ?? who.email,
			role: who.role ?? 40,
			iat: now,
			exp: now + ttlSeconds,
			...extra,
		}),
	);
	const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await key, encoder.encode(`${header}.${payload}`));
	return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
}

/**
 * A one-time sign-in code for a site's admin (/wh-sso): valid for a minute, accepted once
 * (its jti), and refused as an API credential. The site then keeps its own session.
 */
export function signInCode(jwk: SigningJwk, siteId: string, who: SiteIdentity): Promise<string> {
	return siteToken(jwk, siteId, who, 60, { use: "sso", jti: crypto.randomUUID() });
}

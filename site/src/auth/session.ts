/**
 * The site's own sign-in session for its admin, after single sign-on from the platform.
 *
 * The platform's link carries a one-time code (a platform token valid for a minute, with a
 * jti and `use: "sso"`). /wh-sso checks it once and sets this session: an HttpOnly cookie
 * holding the identity and an expiry, signed (HMAC-SHA-256) with a random key this site
 * generates on first use and keeps in its own database. The platform's token is never kept
 * in a URL or a long-lived cookie.
 */
import { OptionsRepository } from "emdash";

export const SESSION_COOKIE = "wh_session";
export const SESSION_SECONDS = 8 * 60 * 60;

const KEY_OPTION = "weareheadless:session-key";
const USED_OPTION = "weareheadless:sso-used";

export type SessionIdentity = { email: string; name: string; role: number; sub?: string };

type Db = ConstructorParameters<typeof OptionsRepository>[0];

/** EmDash's database, from the runtime its middleware started for this request. */
export function runtimeDb(): Db | null {
	const holder = (globalThis as Record<symbol, unknown>)[Symbol.for("emdash:runtime-holder")] as { instance?: { db?: unknown } | null } | undefined;
	return (holder?.instance?.db as Db | undefined) ?? null;
}

const encoder = new TextEncoder();
let keyPromise: Promise<CryptoKey> | null = null;

function b64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(text: string): Uint8Array<ArrayBuffer> {
	const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
	return new Uint8Array(Array.from(atob(padded), (c) => c.charCodeAt(0)));
}

async function sessionKey(db: Db): Promise<CryptoKey> {
	keyPromise ??= (async () => {
		const options = new OptionsRepository(db);
		let raw = await options.get<string>(KEY_OPTION);
		if (!raw) {
			raw = b64url(crypto.getRandomValues(new Uint8Array(32)));
			await options.set(KEY_OPTION, raw);
			// Two first requests could race: whichever write landed is the key.
			raw = (await options.get<string>(KEY_OPTION)) ?? raw;
		}
		return crypto.subtle.importKey("raw", fromB64url(raw), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
	})().catch((error) => {
		keyPromise = null;
		throw error;
	});
	return keyPromise;
}

export async function signSession(db: Db, who: SessionIdentity): Promise<string> {
	const body = b64url(encoder.encode(JSON.stringify({ ...who, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS })));
	const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await sessionKey(db), encoder.encode(body)));
	return `${body}.${b64url(signature)}`;
}

export async function verifySession(db: Db, cookie: string): Promise<SessionIdentity | null> {
	const [body, signature] = cookie.split(".");
	if (!body || !signature) return null;
	const valid = await crypto.subtle.verify("HMAC", await sessionKey(db), fromB64url(signature), encoder.encode(body));
	if (!valid) return null;
	const claims = JSON.parse(new TextDecoder().decode(fromB64url(body))) as SessionIdentity & { exp: number };
	if (!claims.exp || claims.exp < Date.now() / 1000) return null;
	return { email: claims.email, name: claims.name, role: claims.role, sub: claims.sub };
}

/** Marks a one-time code as used. False when it was used before. Expired entries are dropped. */
export async function useOnce(db: Db, jti: string, exp: number): Promise<boolean> {
	const options = new OptionsRepository(db);
	const now = Date.now() / 1000;
	const used = Object.fromEntries(Object.entries((await options.get<Record<string, number>>(USED_OPTION)) ?? {}).filter(([, until]) => until > now));
	if (used[jti]) return false;
	used[jti] = exp;
	await options.set(USED_OPTION, used);
	return true;
}

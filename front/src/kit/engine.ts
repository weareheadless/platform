/**
 * The front's only door to the engine: the content contract its build declares (`contentContract`
 * in front/package.json), matching the released platform front kit (`front/src/kit/engine.ts` in
 * the platform checkout). The composed Worker puts the engine's in-process fetch on a global;
 * nothing goes over the network.
 *
 * The contract name is compiled in by front/astro.config.mjs (`vite.define`) so a build that
 * declares content-v2 calls `/wh-content-v2` and a content-v1 build calls `/wh-content-v1`.
 * Changing a front's contract therefore requires rebuilding the front, never a request flag.
 *
 * Atlas local development attaches its dev-only engine shim to the same global through
 * `scripts/atlas-dev/plugin.mjs`; production has no fallback reader here.
 */
declare const __WH_CONTENT_CONTRACT__: string;

/** The content contract this build reads. */
export const CONTENT_CONTRACT: string = typeof __WH_CONTENT_CONTRACT__ === "string" ? __WH_CONTENT_CONTRACT__ : "content-v1";
export const IS_CONTENT_V2 = CONTENT_CONTRACT === "content-v2";

const ENGINE = Symbol.for("weareheadless:engine");
const ENDPOINT = `https://engine.internal/wh-${CONTENT_CONTRACT}`;
type EngineFetch = (request: Request) => Promise<Response>;

async function engineFor(): Promise<EngineFetch> {
	const attached = (globalThis as Record<symbol, EngineFetch | undefined>)[ENGINE];
	if (attached) return attached;
	throw new Error("The engine is not attached to this Worker");
}

async function call<T>(handle: EngineFetch, fn: string, args: Record<string, unknown>): Promise<T> {
	const response = await handle(new Request(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn, args }) }));
	if (!response.ok) throw new Error(`content ${CONTENT_CONTRACT} ${fn}: ${response.status} ${await response.text()}`);
	return (await response.json()) as T;
}

/** Call the declared content contract (v1 by default, v2 when the build declares it). */
export async function v1<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
	return call<T>(await engineFor(), fn, args);
}

/**
 * The site's settings and all its menus, asked once per request: every component that needs a
 * setting or a menu shares one answer. Keyed by the request's engine handle, which the composed
 * Worker sets for each request.
 */
const siteAnswers = new WeakMap<EngineFetch, Promise<unknown>>();
export async function siteOnce<T>(): Promise<T> {
	const handle = await engineFor();
	if (!siteAnswers.has(handle)) siteAnswers.set(handle, call<T>(handle, "site", { menus: "all" }));
	return siteAnswers.get(handle) as Promise<T>;
}

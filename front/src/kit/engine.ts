/**
 * The front's only door to the engine: version 1 of the content contract. The composed Worker
 * puts the engine's in-process fetch on a global; nothing goes over the network.
 *
 * One resolver: `v1` and `siteOnce` both ask `engineFor()`, which prefers the handle the Worker
 * attached and, in development only, falls back to the server-only virtual module supplied by
 * the workspace's development content integration (src/kit/dev-content.ts). A production build
 * has no fallback, and never contains that module.
 */
const ENGINE = Symbol.for("weareheadless:engine");
type EngineFetch = (request: Request) => Promise<Response>;

async function engineFor(): Promise<EngineFetch> {
	const attached = (globalThis as Record<symbol, EngineFetch | undefined>)[ENGINE];
	if (attached) return attached;
	if (import.meta.env.DEV) {
		// Registered by the workspace's development integration; never in a production build.
		const dev = (await import("virtual:wh-review-content")) as { default: EngineFetch };
		return dev.default;
	}
	throw new Error("The engine is not attached to this Worker");
}

async function call<T>(handle: EngineFetch, fn: string, args: Record<string, unknown>): Promise<T> {
	const response = await handle(new Request("https://engine.internal/wh-content-v1", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn, args }) }));
	if (!response.ok) throw new Error(`content v1 ${fn}: ${response.status} ${await response.text()}`);
	return (await response.json()) as T;
}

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

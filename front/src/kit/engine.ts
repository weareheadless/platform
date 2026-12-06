/**
 * The front's only door to the engine: version 1 of the content contract. The composed Worker
 * puts the engine's in-process fetch on a global; nothing goes over the network.
 */
const ENGINE = Symbol.for("weareheadless:engine");
type EngineFetch = (request: Request) => Promise<Response>;

export async function v1<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
	const engine = (globalThis as Record<symbol, EngineFetch | undefined>)[ENGINE];
	if (!engine) throw new Error("The engine is not attached to this Worker");
	const response = await engine(new Request("https://engine.internal/wh-content-v1", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn, args }) }));
	if (!response.ok) throw new Error(`content v1 ${fn}: ${response.status} ${await response.text()}`);
	return (await response.json()) as T;
}

/**
 * The site's settings and all its menus, asked once per request: every component that needs a
 * setting or a menu shares one answer. Keyed by the request's engine handle, which the composed
 * Worker sets for each request.
 */
const siteAnswers = new WeakMap<EngineFetch, Promise<unknown>>();
export function siteOnce<T>(): Promise<T> {
	const engine = (globalThis as Record<symbol, EngineFetch | undefined>)[ENGINE];
	if (!engine) return Promise.reject(new Error("The engine is not attached to this Worker"));
	if (!siteAnswers.has(engine)) siteAnswers.set(engine, v1<T>("site", { menus: "all" }));
	return siteAnswers.get(engine) as Promise<T>;
}


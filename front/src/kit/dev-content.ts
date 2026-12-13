/**
 * Development-only content integration.
 *
 * The front reads content through the engine's v1 contract and nothing else (src/kit/engine.ts).
 * In the composed Worker the engine is attached in process. In a workspace's development
 * sandbox there is no engine and no database, so the review's content arrives instead as a
 * read-only JSON snapshot supplied by the workspace, outside Git, and this integration turns it
 * into the server-only virtual module `virtual:wh-review-content` that `engineFor()` falls back
 * to in development.
 *
 * One input: WH_REVIEW_SNAPSHOT, the absolute path of the review's JSON snapshot. The snapshot is
 * read in Node when the module loads and inlined into the dev module graph, so the dev runtime
 * (workerd or Node, depending on the adapter) never touches the filesystem and nothing is
 * reachable over HTTP. The module is served to the browser by Vite's module URL, so the dev
 * server refuses that URL; without that, the whole snapshot would be one request away.
 *
 * A production build never imports this file: astro.config.mjs registers it, it no-ops unless
 * `astro dev` is the command, and no snapshot means no fixture, no reader and no fallback.
 * Imported only by astro.config.mjs; never by page, layout, component or kit code.
 */
import { readFileSync } from "node:fs";
import type { AstroIntegration } from "astro";

const VIRTUAL = "virtual:wh-review-content";
const RESOLVED = `\0${VIRTUAL}`;

/**
 * The answers of the frozen contract, site/src/pages/wh-content-v1.ts: `site` (settings and the
 * requested menus, "all" being every menu), `entry` (one entry of a collection by slug),
 * `entries` (a collection, optionally limited and ordered by published_at), and 400 for anything
 * else. Response shapes are the contract's: { settings, menus }, { entry }, { entries }.
 */
const READER = `
const json = (body, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const plain = (entry) => (entry ? { id: entry.id, data: JSON.parse(JSON.stringify(entry.data)) } : null);
export default async function engine(request) {
	const call = await request.json();
	switch (call.fn) {
		case "site": {
			const wanted = call.args?.menus ?? [];
			const menus = fixture.menus ?? {};
			const names = wanted === "all" ? Object.keys(menus) : wanted;
			return json({ settings: JSON.parse(JSON.stringify(fixture.settings ?? {})), menus: Object.fromEntries(names.map((name) => [name, menus[name] ?? null])) });
		}
		case "entry": {
			const entries = fixture.entries?.[call.args.collection] ?? [];
			return json({ entry: plain(entries.find((entry) => entry?.data?.slug === call.args.slug) ?? null) });
		}
		case "entries": {
			const list = [...(fixture.entries?.[call.args.collection] ?? [])];
			const order = call.args.order ?? call.args.orderBy?.published_at ?? "desc";
			list.sort((a, b) => String(a?.data?.published_at ?? "").localeCompare(String(b?.data?.published_at ?? "")) * (order === "asc" ? 1 : -1));
			return json({ entries: list.slice(0, call.args.limit ?? list.length).map(plain) });
		}
		default:
			return json({ error: "unknown function" }, 400);
	}
}
`;

/** A dev server with no snapshot still boots; its first content read says why it cannot answer. */
const UNCONFIGURED = `
export default async function engine() {
	throw new Error("The development content reader has no review snapshot: set WH_REVIEW_SNAPSHOT to the review's JSON snapshot before starting the dev server.");
}
`;

/** Read and parse the review's snapshot, naming the path in the one sentence a failure shows. */
function readSnapshot(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`The development content reader cannot read the review snapshot at ${path}: ${reason}`);
	}
}

function fixtureSource(snapshot: unknown): string {
	return `/* WH_DEV_FIXTURE_MARKER */\nconst fixture = ${JSON.stringify(snapshot)};\n${READER}`;
}

export default function devContent(): AstroIntegration {
	return {
		name: "wh-dev-content",
		hooks: {
			"astro:config:setup": ({ command, updateConfig, logger }) => {
				// The only condition: a build has the engine attached and must have no reader at all.
				if (command !== "dev") return;
				const snapshot = process.env.WH_REVIEW_SNAPSHOT;
				logger.info(snapshot ? `development content from ${snapshot}` : "development content: WH_REVIEW_SNAPSHOT is not set");
				updateConfig({
					vite: {
						plugins: [
							{
								name: "wh-dev-content:virtual",
								resolveId(id) {
									return id === VIRTUAL ? RESOLVED : undefined;
								},
								load(id) {
									if (id !== RESOLVED) return undefined;
									// Read on every module load, so a replaced snapshot is picked up on the next one.
									return snapshot ? fixtureSource(readSnapshot(snapshot)) : UNCONFIGURED;
								},
							},
							{
								// Vite serves any resolved module source by URL
								// (`/@id/__x00__virtual:wh-review-content` answers 200 with the whole
								// snapshot in it). The development reader must never be browser-visible,
								// so the dev server refuses its own module id before Vite's middlewares.
								name: "wh-dev-content:deny-source",
								configureServer(server) {
									server.middlewares.use((req, res, next) => {
										const url = decodeURIComponent(req.url ?? "");
										if (url.includes(VIRTUAL)) {
											res.statusCode = 404;
											res.end("Not found");
											return;
										}
										next();
									});
								},
							},
						],
					},
				});
			},
		},
	};
}

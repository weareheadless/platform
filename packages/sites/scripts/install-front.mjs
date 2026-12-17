#!/usr/bin/env node
/**
 * Give one site one front, and nothing else.
 *
 *   node packages/sites/scripts/install-front.mjs --site <siteId> --front <version>
 *
 * A front release changes a site's public pages. It never moves the site's engine, so this is not
 * a fleet update with a narrow flag set: it takes exactly one site and exactly one front, and it
 * composes the release with the engine that site's Worker already runs (`ENGINE_VERSION`), not
 * with the engine `current.json` names. `update-sites.mjs --set-front` does the same to the Workers
 * it is given, but it opens them with `current.json`'s engine (`const engine = version ?? current.version`),
 * so on a site that is one engine behind it would move that site's engine too — the very thing
 * slice 2 forbids. That script also runs the schema sync unless the installed engine happens to be
 * the release's, reads a signing key for it, and can take a list, `--release` and `--design`.
 *
 * What this does, in order, refusing before anything is uploaded:
 *   1. the site's placement (`sitePlacement`) and database (`findDatabase`) — a front is installed
 *      on a site that exists, never created for one;
 *   2. the engine its Worker carries (`siteEngine`) — a site from before the split has none, and a
 *      front release never gives a site an engine;
 *   3. `openRelease(store, installedEngine, front)`, which refuses an engine that does not serve
 *      the front's declared content contract, naming both versions (release.ts);
 *   4. the stored front's bytes against the version its manifest is stored under
 *      (`frontFingerprint`, the helper the store and `openRelease` use: recomputed, not trusted);
 *   5. one `uploadSiteScript` for that site, with that site's existing database, placement and URL,
 *      and that front composed with the engine it already ran.
 *
 * Never: a schema sync, a design, setup, an API token, `current.json`, a second site, another
 * engine. It is the same upload a fleet update makes, for one site, with the site's own engine.
 *
 * `uploadSiteScript` reads modules and assets from the release and writes one Worker: it never
 * calls a site's own API, so it never mints a site token and needs no `PLATFORM_SIGNING_KEY`.
 *
 * Needs CLOUDFLARE_API_TOKEN (or CLOUDFLARE_SITES_TOKEN) and CLOUDFLARE_ACCOUNT_ID.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const isMain = (() => {
	try {
		return process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
	} catch {
		return false;
	}
})();

/* `provision.ts` uses TypeScript parameter properties, which Node's strip-only mode refuses. A
   re-exec once with the transform keeps this `node install-front.mjs` for the workflow and for a
   person, as proof-parity.mjs already does. Only as the entry point: a test that imports this
   module gets its TypeScript from vitest. */
if (isMain && !process.execArgv.includes("--experimental-transform-types")) {
	const child = spawnSync(process.execPath, ["--experimental-transform-types", SELF, ...process.argv.slice(2)], {
		stdio: "inherit",
		env: process.env,
	});
	process.exit(child.status ?? 1);
}

const { cloudflare } = await import("../src/cloudflare.ts");
const { installFront, InstallRefusal, FRONT_VERSION, refuse } = await import("../src/install.ts");
const { r2RestStore } = await import("../src/release.ts");
export { installFront, InstallRefusal };

/**
 * The two flags this script has. Anything else is refused by name, including the fleet script's
 * own flags, because a broadened blast radius must not be a typo away.
 */
export function parseArgs(argv) {
	const only = ["--site", "--front"];
	const given = {};
	for (let index = 0; index < argv.length; index += 1) {
		const flag = argv[index];
		if (!only.includes(flag)) {
			refuse(`install-front.mjs changes one site's front: it takes --site <id> and --front <version>, not ${JSON.stringify(flag)}`);
		}
		const value = argv[index + 1];
		if (value === undefined || value.startsWith("--")) refuse(`${flag} needs a value`);
		if (given[flag] !== undefined) refuse(`${flag} was given twice`);
		given[flag] = value;
		index += 1;
	}
	if (!given["--site"]) refuse("install-front.mjs needs --site <id>: the one site whose front changes");
	if (!given["--front"]) refuse("install-front.mjs needs --front <version>: the stored front to install, by fingerprint");
	if (!FRONT_VERSION.test(given["--front"])) {
		refuse(`--front ${given["--front"]} is not a front version: a front is named by the 12-hex fingerprint of its bytes (there is no "current", which would make the site follow a default)`);
	}
	return { site: given["--site"], front: given["--front"] };
}

async function main() {
	const { site, front } = parseArgs(process.argv.slice(2));
	const account = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_SITES_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN };
	if (!account.accountId || !account.apiToken) refuse("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (or CLOUDFLARE_SITES_TOKEN) are required to read the release bucket and upload the site's Worker");
	await installFront({ store: r2RestStore(account), cf: cloudflare(account), site, front });
}

if (isMain) {
	try {
		await main();
	} catch (error) {
		console.error(`REFUSED: ${error instanceof Error ? error.message : error}`);
		console.error("Nothing was uploaded; the site still runs what it ran.");
		process.exit(1);
	}
}

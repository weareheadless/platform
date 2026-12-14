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
const { SITES_NAMESPACE, findDatabase, siteEngine, siteFront, siteNames, sitePlacement, siteUrl, uploadSiteScript } = await import("../src/provision.ts");
const { frontFingerprint, gunzip, openRelease, r2RestStore } = await import("../src/release.ts");

/** A refusal: the sentence is the log line, and nothing has been uploaded when it is thrown. */
export class InstallRefusal extends Error {
	constructor(message) {
		super(message);
		this.name = "InstallRefusal";
	}
}
const refuse = (why) => {
	throw new InstallRefusal(why);
};

/** A front is named by the fingerprint of its bytes, so a version is that fingerprint or nothing. */
const FRONT_VERSION = /^[0-9a-f]{12}$/;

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

/**
 * A stored front's version is the fingerprint of its bytes, so the bytes the store holds are
 * recomputed here rather than believed. `openRelease` makes the same check when it reads the
 * modules for the upload; doing it first means a front whose bytes changed under its name is
 * refused before the asset session, not in the middle of the upload.
 */
async function verifyStoredBytes(store, front) {
	const manifestBytes = await store.get(`fronts/${front}/manifest.json`);
	const modulesBytes = await store.get(`fronts/${front}/modules.json.gz`);
	if (!manifestBytes || !modulesBytes) {
		refuse(`front ${front} is not stored whole in the release bucket: fronts/${front}/ needs both manifest.json and modules.json.gz`);
	}
	const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
	const modules = JSON.parse(await gunzip(modulesBytes));
	const actual = await frontFingerprint(modules, manifest.assets ?? {});
	if (actual !== front) {
		refuse(`front ${front} does not match its bytes (${actual}): the store holds different modules under that version, so uploading it would serve bytes the version does not name`);
	}
}

/**
 * Install `front` on `site` with the engine the site already runs. Every refusal is thrown before
 * `uploadSiteScript` is called, so a refused install has uploaded nothing.
 */
export async function installFront({ store, cf, site, front, log = (line) => console.log(line) }) {
	const names = siteNames(site);
	const placement = await sitePlacement(cf, site);
	if (!placement) {
		refuse(`site ${site} has no Worker ${names.script}, in the ${SITES_NAMESPACE} namespace or on the account: a front release installs on a site that exists and never creates one`);
	}
	const databaseId = await findDatabase(cf, names.database);
	if (!databaseId) {
		refuse(`site ${site} has no database ${names.database}: a Worker uploaded without its database would answer with a DB binding that points at nothing`);
	}
	const installedEngine = await siteEngine(cf, site, placement);
	if (!installedEngine) {
		refuse(`site ${site} carries no ENGINE_VERSION binding (a site from before the engine/front split): a front release never gives a site an engine`);
	}

	/* The pair that is installed is the site's own engine and the requested front, and
	   `openRelease` refuses the pair when that engine does not serve the front's contract — the
	   sentence names both versions, e.g. front 786a92c7e15f reading content-v2 beside engine
	   ffedbf761b99 serving content-v1. `current.json` is not read: it names the default, not
	   this site's engine. */
	const release = await openRelease(store, installedEngine, front);
	await verifyStoredBytes(store, front);
	const previousFront = await siteFront(cf, site, placement);

	await uploadSiteScript(cf, release, { siteId: site, databaseId, placement, url: siteUrl(site, placement) });
	log(`${site}: engine ${installedEngine} (unchanged), front ${previousFront ?? "(none)"} → ${front}`);
	return { site, engine: installedEngine, from: previousFront, front };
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

/**
 * Install one front on one site with the engine that site's Worker already runs.
 *
 * This is the library behind `packages/sites/scripts/install-front.mjs` and the dashboard's
 * `POST /api/internal/site-front` route. Every refusal is decided before `uploadSiteScript` is
 * called, so a refused install has uploaded nothing; `dryRun` runs every check and skips only the
 * upload.
 */
import type { Cloudflare } from "./cloudflare.ts";
import { SITES_NAMESPACE, findDatabase, siteEngine, siteFront, siteNames, sitePlacement, siteUrl, uploadSiteScript } from "./provision.ts";
import { frontFingerprint, frontManifestFingerprintAssets, gunzip, openRelease, type ObjectStore } from "./release.ts";

/** A refusal: the sentence is the log line, and nothing has been uploaded when it is thrown. */
export class InstallRefusal extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InstallRefusal";
	}
}

export function refuse(why: string): never {
	throw new InstallRefusal(why);
}

/** A front is named by the fingerprint of its bytes, so a version is that fingerprint or nothing. */
export const FRONT_VERSION = /^[0-9a-f]{12}$/;

/**
 * A stored front's version is the fingerprint of its bytes, so the bytes the store holds are
 * recomputed here rather than believed. `openRelease` makes the same check when it reads the
 * modules for the upload; doing it first means a front whose bytes changed under its name is
 * refused before the asset session, not in the middle of the upload.
 */
export async function verifyStoredBytes(store: ObjectStore, front: string): Promise<void> {
	const manifestBytes = await store.get(`fronts/${front}/manifest.json`);
	const modulesBytes = await store.get(`fronts/${front}/modules.json.gz`);
	if (!manifestBytes || !modulesBytes) {
		refuse(`front ${front} is not stored whole in the release bucket: fronts/${front}/ needs both manifest.json and modules.json.gz`);
	}
	const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as {
		assets?: Record<string, { hash: string; size: number; contentType: string }>;
		staged?: import("./staged-assets.ts").FrontReleaseManifest;
	};
	const modules = JSON.parse(await gunzip(modulesBytes)) as Record<string, string>;
	const actual = await frontFingerprint(modules, frontManifestFingerprintAssets(manifest as Parameters<typeof frontManifestFingerprintAssets>[0]));
	if (actual !== front) {
		refuse(`front ${front} does not match its bytes (${actual}): the store holds different modules under that version, so uploading it would serve bytes the version does not name`);
	}
}

export type InstallFrontOptions = {
	store: ObjectStore;
	cf: Cloudflare;
	site: string;
	front: string;
	/** Run every check a real install makes but skip the one Worker upload. */
	dryRun?: boolean;
	log?: (line: string) => void;
};

/**
 * Install `front` on `site` with the engine the site already runs. Every refusal is thrown before
 * `uploadSiteScript` is called, so a refused install has uploaded nothing.
 */
export async function installFront({
	store,
	cf,
	site,
	front,
	dryRun = false,
	log = (line) => console.log(line),
}: InstallFrontOptions): Promise<{ site: string; engine: string; from: string | null; front: string; dryRun?: true }> {
	if (!FRONT_VERSION.test(front)) {
		refuse(`front ${front} is not a front version: a front is named by the 12-hex fingerprint of its bytes`);
	}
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

	if (dryRun) return { site, engine: installedEngine, from: previousFront, front, dryRun: true };

	await uploadSiteScript(cf, release, { siteId: site, databaseId, placement, url: siteUrl(site, placement) });
	log(`${site}: engine ${installedEngine} (unchanged), front ${previousFront ?? "(none)"} → ${front}`);
	return { site, engine: installedEngine, from: previousFront, front };
}

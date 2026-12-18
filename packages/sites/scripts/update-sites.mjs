#!/usr/bin/env node
/**
 * Upload the current engine release to every hosted site (or the ids given).
 *
 *   node packages/sites/scripts/update-sites.mjs [--release <v>] [--front-for-unsplit <v|current>] [--set-front <v|current>] [--design <id>] [siteId ...]
 *
 * The fleet mechanism: an engine change reaches every platform site the same way. Sites are the
 * Workers named wh-site-*. A worker-hosted site (provider `worker`, its own Worker such as
 * `alaguillotine`) is not a platform engine site and is skipped, including when named explicitly.
 * Each upload keeps the site's own database and bucket, and the
 * site's own front: the front version its Worker carries is read back and uploaded unchanged
 * (its bytes are checked against its version first). A site from before the split has no
 * front; it is refused unless --front-for-unsplit names the front to give it (a one-time move).
 * --set-front changes the front of the sites named (never all: give ids): the owner's choice
 * of a newer front, or a disposable site.
 * After each upload, the site adds what the new template declares and it lacks (new
 * content types, fields, section types and their starting entries), keeping everything
 * that exists. Needs CLOUDFLARE_API_TOKEN (or CLOUDFLARE_SITES_TOKEN), CLOUDFLARE_ACCOUNT_ID
 * and PLATFORM_SIGNING_KEY_FILE.
 */
import { cloudflare } from "../src/cloudflare.ts";
import { readFileSync } from "node:fs";

import { applyDesign, findDatabase, listSites, ownWorkerPlacement, siteEngine, sitePlacement, siteFront, siteNames, siteUrl, syncSiteSchema, uploadSiteScript } from "../src/provision.ts";
import { currentVersions, openRelease, r2RestStore } from "../src/release.ts";

const account = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_SITES_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN };
const cf = cloudflare(account);
// --release <version>: a release other than the current one (a preview, for a demo site).
// --design <id>: then put that design on each site (theme, menus, pages, starter entries).
const args = process.argv.slice(2);
const flag = (name) => {
	const at = args.indexOf(name);
	if (at < 0) return undefined;
	const [, value] = args.splice(at, 2);
	return value;
};
const version = flag("--release");
const design = flag("--design");
const forUnsplit = flag("--front-for-unsplit");
const setFront = flag("--set-front");
const store = r2RestStore(account);
const current = await currentVersions(store);
const engine = version ?? current.version;
// One combined release per front, opened once.
const releases = new Map();
const releaseFor = (front) => {
	if (!releases.has(front ?? "")) releases.set(front ?? "", openRelease(store, engine, front ?? undefined));
	return releases.get(front ?? "");
};
const signingJwk = JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE, "utf8")).private;
if (setFront && !args.length) throw new Error("--set-front changes a site's public pages: name the sites");
// Sites live in the wh-sites namespace (or, until moved, as account Workers); each is updated where it is.
// A worker-hosted site has no wh-site-* Worker: if its own Worker script exists, skip it for the
// fleet update (it is not the platform engine, and must never be overwritten with it).
const sites = args.length
	? await Promise.all(
			args.map(async (siteId) => {
				const placement = await sitePlacement(cf, siteId);
				const ownWorker = placement ? null : await ownWorkerPlacement(cf, siteId);
				return { siteId, placement, ownWorker };
			}),
		)
	: (await listSites(cf)).map((entry) => ({ ...entry, ownWorker: null }));
console.log(`engine ${engine} → ${sites.length} sites`);
let failed = 0;
for (const { siteId, placement, ownWorker } of sites) {
	const started = Date.now();
	try {
		if (!placement && ownWorker) {
			console.log(`  ${siteId}: skipped (worker-hosted site; its own Worker is not the platform engine)`);
			continue;
		}
		if (!placement) throw new Error("no Worker");
		const url = siteUrl(siteId, placement);
		const databaseId = await findDatabase(cf, siteNames(siteId).database);
		if (!databaseId) throw new Error("no database");
		let front = setFront ? (setFront === "current" ? current.front : setFront) : await siteFront(cf, siteId, placement);
		if (!front && forUnsplit) front = forUnsplit === "current" ? current.front : forUnsplit;
		const release = await releaseFor(front);
		if (release.manifest.contracts && !front) throw new Error("site from before the split: pass --front-for-unsplit <version|current> to give it a front");
		const installedEngine = await siteEngine(cf, siteId, placement);
		await uploadSiteScript(cf, release, { siteId, databaseId, placement, url });
		/* A sync reconciles the engine's schema with the site's database. A front-only change has
		   nothing to reconcile: the engine is the one the site already ran, so the upload above
		   changed the site's pages and touched nothing it owns. Running it anyway rewrote section
		   types on every front release, which is a CMS write nobody asked for. */
		const sync = installedEngine && installedEngine === release.manifest.version ? null : await syncSiteSchema(siteId, signingJwk, 90_000, url, release.manifest.version);
		const added = [
			sync ? null : "engine unchanged: no schema sync",
			...((sync?.createdCollections ?? []).map((slug) => `collection ${slug}`)),
			sync?.schema.fields.created && `${sync.schema.fields.created} fields in new collections`,
			...((sync?.addedFields ?? []).map((field) => `field ${field}`)),
			sync?.schema.blockTypes.created && `${sync.schema.blockTypes.created} section types`,
			...((sync?.updatedBlockTypes ?? []).length ? [`${sync.updatedBlockTypes.length} section types updated`] : []),
			...((sync?.incompatibleBlockTypes ?? []).length ? [`INCOMPATIBLE section types: ${sync.incompatibleBlockTypes.join("; ")}`] : []),
			...((sync?.indexedFields ?? []).map((field) => `indexed ${field}`)),
			...(sync?.widened ?? []),
		].filter(Boolean);
		if (design) {
			const applied = await applyDesign(siteId, signingJwk, design, 1, url, release.manifest.version);
			added.push(`design ${design} (pages ${applied.applied?.created ?? "?"}+${applied.applied?.updated ?? "?"}, starter ${applied.starter.join(", ") || "none"}, trashed ${applied.trashed.join(", ") || "none"})`);
		}
		console.log(`  ${siteId}: updated${front ? ` (front ${front})` : ""} in ${((Date.now() - started) / 1000).toFixed(1)} s; added: ${added.join("; ") || "nothing"}`);
	} catch (error) {
		failed += 1;
		console.log(`  ${siteId}: FAILED ${error instanceof Error ? error.message : error}`);
	}
}
process.exit(failed ? 1 : 0);

#!/usr/bin/env node
/**
 * Store the current build of front/ as a front version.
 *
 *   node packages/sites/scripts/release-front.mjs [--no-promote] [--site <siteId>]
 *
 * A front version is named by the fingerprint of its bytes and never changes. Sites keep the
 * front they have: storing a new one changes no site. Unless --no-promote, current.json names
 * it as the front new sites are created with. Run `npx astro build` in front/ first.
 *
 * `--site <siteId>` stores the front for that site and never promotes it: a site's own design
 * change must not become the default every new site is created with. It needs a source revision
 * (`--repo`, `--sha`, `--tree`) so the stored artifact says which commit it came from, which is
 * what the protected publish step later checks; a promotion needs one for the same reason.
 *
 * The content contract is not a flag: the build declares it (front/package.json, copied into
 * dist/content-contract.txt) and packaging refuses a build that does not say which contract it
 * reads, or one whose declaration is not the contract this platform stores.
 *
 * The work is in src/front-artifact.ts: packaging, validation and the store are functions, so a
 * build that is not a front fails with a sentence before anything is written.
 *
 * Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
 */
import { fileURLToPath } from "node:url";

import { packageFront, storeFront } from "../src/front-artifact.ts";
import { account, bucket } from "./build-store.mjs";

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const site = flag("--site");
/* A per-site store is never a promotion: asking for both is a contradiction the store refuses,
   so the flag simply takes precedence and says so in its output. */
const promote = !argv.includes("--no-promote") && !site;

/** The repository revision this build came from, when the caller knows it. */
const source = (() => {
	const repo = flag("--repo");
	const sha = flag("--sha");
	const tree = flag("--tree");
	if (!repo && !sha && !tree) return undefined;
	if (!repo || !sha || !tree) throw new Error("a stored front names its whole source: pass --repo, --sha and --tree together");
	return { repo, sha, tree };
})();

const dist = fileURLToPath(new URL("../../../front/dist/", import.meta.url));
const designsDir = fileURLToPath(new URL("../../../front/src/designs/", import.meta.url));

/* Refused here, before the bucket is even ensured: the store refuses it too, but a CLI that has
   already created a bucket for a store it will not make is a store call made for nothing. */
if ((site || promote) && !source) throw new Error("a stored front names the revision it was built from: pass --repo, --sha and --tree, because the protected publish step compares them with the change that was approved");

// Everything a build must pass is checked here, before the store is touched. The contract comes
// from the build's own declaration; the CLI never supplies one.
const packaged = await packageFront({ dist, designsDir, source });

console.log(`front ${packaged.version}: ${Object.keys(packaged.modules).length} modules, ${Object.keys(packaged.assets).length} assets`);
const connection = bucket(account());
await connection.ensure();
const stored = await storeFront(
	{ get: (key) => connection.store.get(key), put: (key, body, type) => connection.put(key, body, type) },
	packaged,
	{ promote, site },
);

if (!stored.stored) console.log("already stored (same bytes)");
if (stored.promoted) console.log(`new sites now get front ${packaged.version}`);
if (stored.site) console.log(`stored for site ${stored.site}; current.json unchanged`);
console.log(`FRONT=${packaged.version}`);

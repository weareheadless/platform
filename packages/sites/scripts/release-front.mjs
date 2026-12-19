#!/usr/bin/env node
/**
 * Store a front as a front version: a build of front/, or an artifact packaged elsewhere.
 *
 *   node packages/sites/scripts/release-front.mjs [--promote] [--site <siteId>]
 *        [--from <artifactDir>] [--repo <r> --sha <s> --tree <t>]
 *
 * A front version is named by the fingerprint of its bytes and never changes. Sites keep the
 * front they have and storing an ordinary artifact changes no fleet default: current.json is
 * only rewritten when `--promote` is passed explicitly. Promotion requires a complete,
 * compatible pair in the store (current.json names an engine whose manifest and modules are
 * stored and whose contracts include this front's contract), and is refused with `--site`.
 * `--no-promote` is accepted for compatibility and is the default. Run `npx astro build` in
 * front/ first.
 *
 * `--site <siteId>` stores the front for that site and never promotes it: a site's own design
 * change must not become the default every new site is created with. It needs a source revision
 * (`--repo`, `--sha`, `--tree`, or one recorded in the artifact) so the stored artifact says
 * which commit it came from, which is what the protected publish step later checks; a promotion
 * needs one for the same reason.
 *
 * `--from <dir>` stores an artifact written by pack-front.mjs instead of packaging front/dist:
 * a hosted site's own checkout is built and packaged by a job with no credentials, and only
 * this protected step may reach the bucket. The artifact's manifest, modules and asset bytes are
 * handed to `storeFront` unchanged. Where each check runs, so the two paths cannot disagree:
 *
 *   - the build's own declaration of the content contract: pack-front (or this script, for
 *     front/dist) through `packageFront`; with `--from` the artifact's manifest is held to the
 *     same contract this platform stores, and nothing on the command line can state one;
 *   - module namespace, entry module, provenance and fingerprint: `packageFront` for a build,
 *     `validateFrontArtifact` for an artifact — the same rules, run before the bucket exists;
 *   - asset bytes against the hash they are stored under, and a stored version never changing:
 *     `storeFront`, for both paths, because that is where the bytes are written;
 *   - promotion completeness and compatibility with the current engine's release: `storeFront`,
 *     for both, and only when `--promote` was passed explicitly and no `--site` was given.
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
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { FRONT_CONTRACTS, isFrontContract, packageFront, storeFront, validateFrontArtifact } from "../src/front-artifact.ts";
import { gunzip } from "../src/release.ts";
import { account, bucket } from "./build-store.mjs";

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const site = flag("--site");
/* Storing is the default; promotion is a separate explicit operation that needs --promote. A
   per-site store is never a promotion, so --site with --promote is refused before any work. */
const promote = argv.includes("--promote");
if (promote && argv.includes("--no-promote")) throw new Error("--promote and --no-promote contradict each other: pass --promote to make this front the default, or neither to store it without promoting");
if (promote && site) throw new Error(`--promote and --site ${site} contradict each other: a front stored for one site never promotes current.json, which names the front new sites are created with`);
const from = flag("--from");

/* The contract belongs to the build, never to the caller: a flag that named one could store a
   content-v2 build as a front this platform serves. */
if (argv.includes("--contract")) throw new Error("there is no --contract flag: a front build declares the content contract it reads (dist/content-contract.txt), and this script only repeats the declaration it finds");

/** The repository revision this build came from, when the caller knows it. */
const wantSource = () => {
	const repo = flag("--repo");
	const sha = flag("--sha");
	const tree = flag("--tree");
	if (!repo && !sha && !tree) return undefined;
	if (!repo || !sha || !tree) throw new Error("a stored front names its whole source: pass --repo, --sha and --tree together");
	return { repo, sha, tree };
};

/**
 * The revision an artifact is stored under. An artifact's manifest may carry its own, the caller
 * may repeat it, and a disagreement is refused in the words `storeFront` uses, because that is
 * the check it would make a moment later. Both are resolved here, before the bucket is ensured:
 * a store refused for provenance must not first create a bucket for it.
 */
function provenance(stored, supplied) {
	if (!stored) return supplied;
	if (!supplied) return stored;
	for (const field of ["repo", "sha", "tree"]) {
		if (stored[field] !== supplied[field]) throw new Error(`front was built from ${field} ${stored[field]}, not ${supplied[field]}: refusing to store it under a provenance it does not have`);
	}
	return stored;
}

/** An artifact written by pack-front.mjs: its manifest, its modules and its asset bytes. */
async function readArtifact(dir) {
	const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
	if (!isFrontContract(manifest.contract)) throw new Error(`the artifact in ${dir} reads contract ${manifest.contract}, not a supported contract (${FRONT_CONTRACTS.join(", ")}): this platform stores only ${FRONT_CONTRACTS.join(" and ")} fronts`);
	const modules = JSON.parse(await gunzip(new Uint8Array(await readFile(join(dir, "modules.json.gz")))));
	const assets = {};
	for (const [path, entry] of Object.entries(manifest.assets ?? {})) {
		/* The bytes are attached, not re-read from a build: the artifact is all this step has, and
		   storeFront checks each one against the hash it is stored under. */
		assets[path] = { ...entry, bytes: new Uint8Array(await readFile(join(dir, "assets", entry.hash))) };
	}
	return { version: manifest.version, modules, assets, designs: manifest.designs ?? {}, manifest };
}

const dist = fileURLToPath(new URL("../../../front/dist/", import.meta.url));
const designsDir = fileURLToPath(new URL("../../../front/src/designs/", import.meta.url));

const supplied = wantSource();
const packaged = from ? await readArtifact(from) : await packageFront({ dist, designsDir, source: supplied });
const source = provenance(packaged.manifest.source, supplied);

/* Refused here, before the bucket is even ensured: the store refuses it too, but a CLI that has
   already created a bucket for a store it will not make is a store call made for nothing. */
if ((site || promote) && !source) throw new Error("a stored front names the revision it was built from: pass --repo, --sha and --tree, because the protected publish step compares them with the change that was approved");

if (from) {
	/* The artifact was packaged from a build, but this step holds only what came out of the
	   artifact, so it proves the same invariants packageFront proves for a build: the contract,
	   the module namespace, the entry module, the revision, and that the version is the
	   fingerprint of the bytes it is about to store. */
	await validateFrontArtifact({ manifest: packaged.manifest, modules: packaged.modules }, source);
}

console.log(from ? `artifact ${from}: ${Object.keys(packaged.modules).length} modules, ${Object.keys(packaged.assets).length} assets` : `front ${packaged.version}: ${Object.keys(packaged.modules).length} modules, ${Object.keys(packaged.assets).length} assets`);
const connection = bucket(account());
await connection.ensure();
const stored = await storeFront(
	{ get: (key) => connection.store.get(key), put: (key, body, type) => connection.put(key, body, type) },
	packaged,
	{ promote, site },
);

if (!stored.stored) console.log("already stored (same bytes)");
if (stored.promoted) console.log(`promoted: new sites now get front ${packaged.version}`);
else if (stored.site) console.log(`stored for site ${stored.site}; not promoted: current.json unchanged`);
else console.log(`stored without promotion: current.json unchanged (pass --promote with a complete compatible engine to make new sites use front ${packaged.version})`);
console.log(`FRONT=${packaged.version}`);

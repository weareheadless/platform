#!/usr/bin/env node
/**
 * Package a front build as an artifact, with no credentials and no store.
 *
 *   node packages/sites/scripts/pack-front.mjs --dist <dir> --designs <dir> --out <dir> \
 *        --repo <owner/name> --sha <commit> --tree <tree> [--no-source]
 *
 * This is the unprivileged half of a front release: it reads a build directory, reads the
 * designs, runs every check `packageFront` makes, and writes what the protected publish step
 * needs into `--out`:
 *
 *   manifest.json      the packaged manifest, with `source` when a revision is given
 *   modules.json.gz    the Worker modules, exactly the bytes the store uploads
 *   assets/<hash>      each static file under the key the store uses for it
 *
 * Nothing here reaches the network or needs a token, so a hosted site's own build can be
 * packaged by a job that holds no credentials. Storing is the other half (release-front.mjs
 * --from), and it runs behind the protected environment.
 *
 * The revision is not optional: `--repo`, `--sha` and `--tree` are refused unless all three are
 * given, because the protected publish step compares an artifact's provenance with the change
 * that was approved. `--no-source` says out loud that this build names none: it can be tested,
 * but a store for a site (or a promotion) refuses it.
 *
 * The content contract is never a flag: the build declares it in `dist/content-contract.txt`,
 * and packaging refuses a build that does not say which contract it reads.
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { packageFront } from "../src/front-artifact.ts";

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const required = (name) => {
	const value = flag(name);
	if (!value) throw new Error(`${name} is required: pass ${name} <directory>`);
	return value;
};

const dist = required("--dist");
const designsDir = required("--designs");
const out = required("--out");

/* Provenance, or the explicit statement that there is none. A half-given revision is refused
   rather than completed from the other fields: two of three is not a revision. */
const repo = flag("--repo");
const sha = flag("--sha");
const tree = flag("--tree");
const given = [repo, sha, tree].filter((value) => value !== undefined).length;
const noSource = argv.includes("--no-source");
if (noSource && given > 0) throw new Error("--no-source contradicts --repo/--sha/--tree: an artifact either names the revision it was built from or says it names none");
if (!noSource && given !== 3) throw new Error("pass --repo, --sha and --tree together, because the protected publish step compares them with the change that was approved; pass --no-source only to build an artifact that can be tested and never stored");
const source = noSource ? undefined : { repo, sha, tree };

/** Gzip, the way the store's modules object is written (release.ts gzip), without a dependency. */
async function gzip(text) {
	const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/* The artifact is written into a fresh directory: a second build into the same place would mix
   two revisions' modules and assets, and the manifest could only describe one of them. */
await mkdir(out, { recursive: true });
const present = await readdir(out);
if (present.length > 0) throw new Error(`${out} is not empty: write an artifact into a fresh directory, so two builds cannot be mixed into one`);

// Every refusal a front build can earn happens here, before anything is written: packageFront
// runs the contract declaration, module namespace, development-reader, asset path and collision
// checks, and names the file it is about.
const packaged = await packageFront({ dist, designsDir, source });

const modulesText = JSON.stringify(packaged.modules);
await writeFile(join(out, "manifest.json"), `${JSON.stringify(packaged.manifest, null, 2)}\n`, "utf8");
await writeFile(join(out, "modules.json.gz"), await gzip(modulesText));

await mkdir(join(out, "assets"), { recursive: true });
for (const asset of Object.values(packaged.assets)) {
	/* The bytes packageFront hashed are the bytes written: it read them from the build, and the
	   hash in the manifest is that read. The store checks the bytes against the hash again. */
	const bytes = asset.bytes ?? (await readFile(asset.file));
	await writeFile(join(out, "assets", asset.hash), bytes);
}

console.log(`packaged ${out}`);
console.log(`front ${packaged.version}: ${Object.keys(packaged.modules).length} modules, ${Object.keys(packaged.assets).length} assets`);
console.log(`contract ${packaged.manifest.contract} (read from ${join(dist, "content-contract.txt")}, not supplied by a caller)`);
console.log(
	source
		? `source ${source.repo}@${source.sha} tree ${source.tree} (this artifact names its revision, so the protected publish step can compare it with the approved change)`
		: "no source (--no-source): this artifact names no revision, so it can be tested but never stored for a site or promoted",
);
console.log(`FRONT=${packaged.version}`);
